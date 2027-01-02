import { useRef, useState, useEffect, useCallback } from 'react';
import { useRecoilValue } from 'recoil';
import { useToastContext } from '@librechat/client';
import type { SpeechLanguage } from '~/speech/engine';
import type { Capture } from '~/speech/capture';
import { claimMicrophone, isMicrophoneFree, releaseMicrophone } from './microphone';
import { recognizer, isSupported } from '~/speech/recognizer';
import { END_SILENCE_MS, START_SILENCE_MS } from './silence';
import { openCapture } from '~/speech/capture';
import { DOWNLOAD_MB } from '~/speech/models';
import useLocalize from '../useLocalize';
import { logger } from '~/utils';
import store from '~/store';

const DOWNLOAD_TOAST = 'speech-models';
const SILENCE_CHECK_MS = 500;

/** The language picked in Settings, when it is one the models know; otherwise it is detected. */
export function chosenLanguage(setting: string): SpeechLanguage | undefined {
  const code = setting.toLowerCase().split('-')[0];
  return code === 'bn' || code === 'en' ? code : undefined;
}

interface Take {
  takeId?: number;
  capture?: Capture;
  text: string;
  /** When words last arrived, or when the take began. */
  heardAt: number;
  stopping?: boolean;
}

/**
 * Dictation recognised on this device: words appear while they are spoken, and the audio is never
 * sent anywhere. The models are downloaded once, the first time the mic is pressed.
 */
const useSpeechToTextDevice = (
  setText: (text: string, takeId?: number) => void,
  onTranscriptionComplete: (text: string, takeId?: number) => void,
  onTranscriptionSettled: (takeId?: number) => void,
  autoSendText: number,
) => {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const languageSTT = useRecoilValue<string>(store.languageSTT);
  const autoTranscribeAudio = useRecoilValue<boolean>(store.autoTranscribeAudio);

  const self = useRef({}).current;
  const takeRef = useRef<Take | null>(null);
  const downloadingRef = useRef(false);
  const sendTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const silenceTimerRef = useRef<ReturnType<typeof setInterval>>();
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  /** Callbacks of a take outlive the render it started in. */
  const latest = useRef({ setText, onTranscriptionComplete, onTranscriptionSettled, autoSendText });
  latest.current = { setText, onTranscriptionComplete, onTranscriptionSettled, autoSendText };

  const release = useCallback(() => {
    clearInterval(silenceTimerRef.current);
    takeRef.current?.capture?.close();
    takeRef.current = null;
    analyserRef.current = null;
    releaseMicrophone(self);
  }, [self]);

  const end = useCallback(
    (takeId?: number) => {
      release();
      setIsListening(false);
      setIsLoading(false);
      latest.current.onTranscriptionSettled(takeId);
    },
    [release],
  );

  const abortRecording = useCallback(() => {
    clearTimeout(sendTimerRef.current);
    if (takeRef.current) {
      recognizer.drop();
      release();
    }
    setIsListening(false);
    setIsLoading(false);
  }, [release]);

  const stopRecording = useCallback(async () => {
    const take = takeRef.current;
    if (!take?.capture || take.stopping) {
      return;
    }
    take.stopping = true;
    clearInterval(silenceTimerRef.current);
    setIsListening(false);
    setIsLoading(true);
    await take.capture.stop();
    if (takeRef.current !== take) {
      return;
    }
    const text = await recognizer.finish();
    if (takeRef.current !== take) {
      return;
    }
    const { takeId } = take;
    if (text) {
      latest.current.setText(text, takeId);
    } else {
      showToast({ message: localize('com_ui_speech_no_speech'), status: 'warning', tone: 'soft' });
    }
    end(takeId);
    const delay = latest.current.autoSendText;
    if (text && delay > -1) {
      sendTimerRef.current = setTimeout(
        () => latest.current.onTranscriptionComplete(text, takeId),
        delay * 1000,
      );
    }
  }, [end, localize, showToast]);

  const stopRef = useRef(stopRecording);
  stopRef.current = stopRecording;

  const download = useCallback(async () => {
    if (downloadingRef.current) {
      return;
    }
    downloadingRef.current = true;
    const size = String(DOWNLOAD_MB);
    let shown = -1;
    const show = (percent: number) => {
      if (percent === shown) {
        return;
      }
      shown = percent;
      showToast({
        id: DOWNLOAD_TOAST,
        status: 'loading',
        message: localize('com_ui_speech_downloading', { percent: String(percent) }),
        description: localize('com_ui_speech_downloading_info', { size }),
      });
    };
    show(0);
    try {
      await recognizer.load((loaded, total) => show(Math.floor((loaded / total) * 20) * 5));
      showToast({
        id: DOWNLOAD_TOAST,
        status: 'success',
        message: localize('com_ui_speech_download_ready'),
      });
    } catch (error) {
      logger.error('Failed to get the speech models:', error);
      showToast({
        id: DOWNLOAD_TOAST,
        status: 'warning',
        tone: 'soft',
        message: localize('com_ui_speech_download_failed'),
        action: { label: localize('com_ui_try_again'), onClick: () => downloadRef.current() },
      });
    } finally {
      downloadingRef.current = false;
    }
  }, [localize, showToast]);
  const downloadRef = useRef(download);
  downloadRef.current = download;

  /** Ends a take by itself: after a pause when Auto-transcribe is on, or when nobody is there. */
  const watchSilence = useCallback((take: Take) => {
    silenceTimerRef.current = setInterval(() => {
      const patience = take.text ? END_SILENCE_MS : START_SILENCE_MS;
      if (Date.now() - take.heardAt > patience) {
        void stopRef.current();
      }
    }, SILENCE_CHECK_MS);
  }, []);

  const startRecording = useCallback(
    async (takeId?: number, unattended = false) => {
      if (takeRef.current) {
        return;
      }
      if (!isMicrophoneFree(self)) {
        showToast({ message: localize('com_ui_speech_in_use'), status: 'warning' });
        return;
      }
      clearTimeout(sendTimerRef.current);
      claimMicrophone(self);
      const take: Take = { takeId, text: '', heardAt: Date.now() };
      takeRef.current = take;

      const ready = await recognizer.isReady();
      if (takeRef.current !== take) {
        return;
      }
      if (!ready) {
        end(takeId);
        void download();
        return;
      }

      void recognizer.load();
      try {
        const capture = await openCapture(
          (chunk) => takeRef.current === take && recognizer.push(chunk),
          () => takeRef.current === take && void stopRef.current(),
        );
        if (takeRef.current !== take) {
          capture.close();
          return;
        }
        take.capture = capture;
        take.heardAt = Date.now();
        analyserRef.current = capture.analyser;
        recognizer.start(capture.rate, chosenLanguage(languageSTT), {
          onText: (text) => {
            take.text = text;
            take.heardAt = Date.now();
            latest.current.setText(text, takeId);
          },
          onError: (error) => {
            logger.error('On-device speech recognition failed:', error);
            end(takeId);
            showToast({
              status: 'warning',
              tone: 'soft',
              message: localize('com_ui_speech_transcription_failed'),
            });
          },
        });
        setIsListening(true);
        if (autoTranscribeAudio || unattended) {
          watchSilence(take);
        }
      } catch (error) {
        if (takeRef.current !== take) {
          return;
        }
        logger.error('Failed to open the microphone:', error);
        end(takeId);
        showToast({
          status: 'warning',
          tone: 'soft',
          message: localize('com_ui_microphone_unavailable'),
        });
      }
    },
    [self, autoTranscribeAudio, download, end, languageSTT, localize, showToast, watchSilence],
  );

  useEffect(
    () => () => {
      clearTimeout(sendTimerRef.current);
      if (takeRef.current) {
        recognizer.drop();
        release();
      }
    },
    [release],
  );

  return {
    isListening,
    isLoading,
    analyserRef,
    startRecording,
    stopRecording,
    abortRecording,
    unavailable: isSupported() ? null : localize('com_ui_speech_device_not_supported'),
  };
};

export default useSpeechToTextDevice;
