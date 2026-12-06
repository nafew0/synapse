import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import useSpeechToTextExternal from '../useSpeechToTextExternal';
import store from '~/store';

const mockSpeechToText = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      speechToText: (data: FormData) => mockSpeechToText(data),
    },
  };
});

const mockShowToast = jest.fn();

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: mockShowToast }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

/** jsdom has no microphone: a recorder that hands out one chunk on stop, like a short recording. */
class FakeMediaRecorder extends EventTarget {
  static isTypeSupported = () => true;
  state: 'inactive' | 'recording' = 'inactive';
  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    const data = Object.assign(new Event('dataavailable'), { data: new Blob(['voice']) });
    this.dispatchEvent(data);
    this.dispatchEvent(new Event('stop'));
  }
}

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <RecoilRoot
    initializeState={({ set }) => {
      set(store.speechToText, true);
      set(store.autoTranscribeAudio, false);
      set(store.autoSendText, -1);
    }}
  >
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  </RecoilRoot>
);

describe('useSpeechToTextExternal cancel', () => {
  let resolveTranscription: (value: { text: string }) => void;

  beforeEach(() => {
    Object.assign(window, { MediaRecorder: FakeMediaRecorder });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: jest.fn() }] }),
      },
    });
    mockShowToast.mockReset();
    mockSpeechToText.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTranscription = resolve;
        }),
    );
  });

  afterEach(() => jest.restoreAllMocks());

  const startListening = async () => {
    const setText = jest.fn();
    const onComplete = jest.fn();
    const hook = renderHook(() => useSpeechToTextExternal(setText, onComplete), { wrapper });
    await act(async () => {
      hook.result.current.externalStartRecording();
    });
    await waitFor(() => expect(hook.result.current.isListening).toBe(true));
    return { ...hook, setText, onComplete };
  };

  it('throws the recording away without sending it', async () => {
    const { result } = await startListening();

    act(() => result.current.cancelRecording());

    expect(result.current.isListening).toBe(false);
    expect(mockSpeechToText).not.toHaveBeenCalled();
  });

  it('ignores a transcription that arrives after cancel', async () => {
    const { result, setText } = await startListening();

    act(() => result.current.externalStopRecording());
    await waitFor(() => expect(result.current.isLoading).toBe(true));
    act(() => result.current.cancelRecording());
    expect(result.current.isLoading).toBe(false);

    await act(async () => resolveTranscription({ text: 'আজকের মিটিং কখন?' }));

    expect(mockSpeechToText).toHaveBeenCalledTimes(1);
    expect(setText).not.toHaveBeenCalled();
  });

  it('still puts the text in the box when the recording is stopped normally', async () => {
    const { result, setText } = await startListening();

    act(() => result.current.externalStopRecording());
    await waitFor(() => expect(mockSpeechToText).toHaveBeenCalledTimes(1));
    await act(async () => resolveTranscription({ text: 'আজকের মিটিং কখন?' }));

    await waitFor(() => expect(setText).toHaveBeenCalledWith('আজকের মিটিং কখন?'));
  });

  it('keeps the text in the box without sending when stopped from the mic', async () => {
    const { result, setText, onComplete } = await startListening();

    act(() => result.current.externalStopRecording());
    await waitFor(() => expect(mockSpeechToText).toHaveBeenCalledTimes(1));
    await act(async () => resolveTranscription({ text: 'আজকের মিটিং কখন?' }));

    await waitFor(() => expect(setText).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('sends as soon as the text arrives when stopped from the send button', async () => {
    const { result, onComplete } = await startListening();

    act(() => result.current.externalStopRecording({ send: true }));
    await waitFor(() => expect(mockSpeechToText).toHaveBeenCalledTimes(1));
    await act(async () => resolveTranscription({ text: 'আজকের মিটিং কখন?' }));

    await waitFor(() => expect(onComplete).toHaveBeenCalledWith('আজকের মিটিং কখন?'));
  });

  it('shows a calm warning when transcription fails, and Try again resends the same recording', async () => {
    let rejectTranscription: (error: Error) => void = () => undefined;
    mockSpeechToText.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectTranscription = reject;
        }),
    );
    const { result, setText } = await startListening();

    act(() => result.current.externalStopRecording());
    await waitFor(() => expect(mockSpeechToText).toHaveBeenCalledTimes(1));
    await act(async () => rejectTranscription(new Error('402')));

    await waitFor(() => expect(mockShowToast).toHaveBeenCalled());
    const toast = mockShowToast.mock.calls[0][0];
    expect(toast).toMatchObject({
      message: 'com_nav_stt_process_error',
      status: 'warning',
      tone: 'soft',
      action: { label: 'com_ui_try_again' },
    });

    act(() => toast.action.onClick());
    await waitFor(() => expect(mockSpeechToText).toHaveBeenCalledTimes(2));
    expect(mockSpeechToText.mock.calls[1][0]).toBe(mockSpeechToText.mock.calls[0][0]);
    expect(result.current.isLoading).toBe(true);

    await act(async () => resolveTranscription({ text: 'আজকের মিটিং কখন?' }));
    await waitFor(() => expect(setText).toHaveBeenCalledWith('আজকের মিটিং কখন?'));
  });

  it('says voice input is unavailable when the provider refuses, not that the recording failed', async () => {
    mockSpeechToText.mockImplementationOnce(() =>
      Promise.reject({
        response: { status: 500, data: { code: 'model_unavailable', requestId: 'req-1' } },
      }),
    );
    const { result } = await startListening();

    act(() => result.current.externalStopRecording());

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'com_nav_stt_unavailable',
          status: 'warning',
          action: expect.objectContaining({ label: 'com_ui_try_again' }),
        }),
      ),
    );
  });

  it('offers to start the microphone again when it is blocked', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new Error('NotAllowedError')) },
    });
    const { result } = renderHook(() => useSpeechToTextExternal(jest.fn(), jest.fn()), { wrapper });

    await act(async () => {
      result.current.externalStartRecording();
    });

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'com_nav_stt_permission_denied',
          status: 'warning',
          tone: 'soft',
          action: expect.objectContaining({ label: 'com_ui_try_again' }),
        }),
      ),
    );
  });
});
