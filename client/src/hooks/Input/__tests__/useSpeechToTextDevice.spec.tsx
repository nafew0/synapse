import { RecoilRoot } from 'recoil';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { MutableSnapshot } from 'recoil';
import useSpeechToTextDevice, { chosenLanguage } from '../useSpeechToTextDevice';
import { isMicrophoneFree } from '../microphone';
import { recognizer } from '~/speech/recognizer';
import { openCapture } from '~/speech/capture';
import store from '~/store';

const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('~/speech/spawn', () => ({ spawnWorker: jest.fn() }));
jest.mock('~/speech/capture', () => ({ openCapture: jest.fn() }));

const capture = { rate: 48000, analyser: {}, stop: jest.fn(), close: jest.fn() };
const fetchSpy = jest.fn();

function setup(autoSendText = -1, settings?: (snapshot: MutableSnapshot) => void) {
  const setText = jest.fn();
  const complete = jest.fn();
  const settled = jest.fn();
  const hook = renderHook(() => useSpeechToTextDevice(setText, complete, settled, autoSendText), {
    wrapper: ({ children }) => <RecoilRoot initializeState={settings}>{children}</RecoilRoot>,
  });
  return { ...hook, setText, complete, settled };
}

describe('useSpeechToTextDevice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = fetchSpy;
    capture.stop.mockResolvedValue(undefined);
    (openCapture as jest.Mock).mockResolvedValue(capture);
    jest.spyOn(recognizer, 'isReady').mockResolvedValue(true);
    jest.spyOn(recognizer, 'load').mockResolvedValue(undefined);
    jest.spyOn(recognizer, 'start').mockImplementation(() => undefined);
    jest.spyOn(recognizer, 'push').mockImplementation(() => undefined);
    jest.spyOn(recognizer, 'drop').mockImplementation(() => undefined);
    jest.spyOn(recognizer, 'finish').mockResolvedValue('আমি ভালো আছি');
  });

  it('writes words as they are heard, then the finished text, and sends nothing out', async () => {
    const { result, setText, settled, complete } = setup();
    await act(() => result.current.startRecording(7));
    expect(result.current.isListening).toBe(true);

    const [rate, language, handlers] = (recognizer.start as jest.Mock).mock.calls[0];
    expect([rate, language]).toEqual([48000, undefined]);
    act(() => handlers.onText('আমি'));
    expect(setText).toHaveBeenLastCalledWith('আমি', 7);

    await act(() => result.current.stopRecording());
    expect(setText).toHaveBeenLastCalledWith('আমি ভালো আছি', 7);
    expect(settled).toHaveBeenCalledWith(7);
    expect(complete).not.toHaveBeenCalled();
    expect(result.current.isListening).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(isMicrophoneFree({})).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('downloads the models first when they are missing, without opening the microphone', async () => {
    jest.spyOn(recognizer, 'isReady').mockResolvedValue(false);
    const { result, settled } = setup();
    await act(() => result.current.startRecording(1));

    expect(openCapture).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledWith(1);
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'loading',
        message: expect.stringContaining('com_ui_speech_downloading'),
      }),
    );
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: 'com_ui_speech_download_ready' }),
      ),
    );
  });

  it('offers to try a failed download again', async () => {
    jest.spyOn(recognizer, 'isReady').mockResolvedValue(false);
    const load = jest.spyOn(recognizer, 'load').mockRejectedValue(new Error('offline'));
    const { result } = setup();
    await act(() => result.current.startRecording(1));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: 'com_ui_speech_download_failed' }),
      ),
    );
    await act(async () => mockShowToast.mock.lastCall[0].action.onClick());
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('drops a take without writing anything', async () => {
    const { result, setText } = setup();
    await act(() => result.current.startRecording(1));
    act(() => result.current.abortRecording());
    expect(recognizer.drop).toHaveBeenCalled();
    expect(capture.close).toHaveBeenCalled();
    expect(setText).not.toHaveBeenCalled();
    expect(result.current.isListening).toBe(false);
  });

  it('lets go of a microphone that opens after the take was dropped', async () => {
    let open: (value: typeof capture) => void = () => undefined;
    (openCapture as jest.Mock).mockReturnValue(new Promise((resolve) => (open = resolve)));
    const { result } = setup();
    let started: Promise<void> = Promise.resolve();
    await act(async () => {
      started = result.current.startRecording(1);
    });
    act(() => result.current.abortRecording());
    await act(async () => {
      open(capture);
      await started;
    });
    expect(capture.close).toHaveBeenCalled();
    expect(recognizer.start).not.toHaveBeenCalled();
  });

  it('ends the take and keeps its words when recognition fails', async () => {
    const { result, setText, settled } = setup();
    await act(() => result.current.startRecording(1));
    const { onText, onError } = (recognizer.start as jest.Mock).mock.calls[0][2];
    act(() => onText('hello'));
    act(() => onError(new Error('trap')));
    expect(setText).toHaveBeenLastCalledWith('hello', 1);
    expect(settled).toHaveBeenCalledWith(1);
    expect(result.current.isListening).toBe(false);
    expect(capture.close).toHaveBeenCalled();
  });

  it('sends by itself only when Auto Send Text is on', async () => {
    const { result, complete } = setup(0);
    await act(() => result.current.startRecording(3));
    await act(() => result.current.stopRecording());
    await waitFor(() => expect(complete).toHaveBeenCalledWith('আমি ভালো আছি', 3));
  });

  it('ends after a pause when Auto-transcribe is on, and only once', async () => {
    jest.useFakeTimers();
    try {
      const { result } = setup(-1, ({ set }) => set(store.autoTranscribeAudio, true));
      await act(() => result.current.startRecording(1));
      act(() => (recognizer.start as jest.Mock).mock.calls[0][2].onText('hello'));
      await act(() => jest.advanceTimersByTimeAsync(5000));
      expect(recognizer.finish).toHaveBeenCalledTimes(1);
      expect(result.current.isListening).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses the language from Settings when the models know it', () => {
    expect(['bn-BD', 'en-US', 'hi-IN', ''].map(chosenLanguage)).toEqual([
      'bn',
      'en',
      undefined,
      undefined,
    ]);
  });
});
