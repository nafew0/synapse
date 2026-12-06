import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, fireEvent, render, screen } from '@testing-library/react';
import AudioRecorder from '../AudioRecorder';
import store from '~/store';

let mockSpeechToTextEndpoint = 'browser';
let mockBrowserIsListening = false;
let mockExternalIsListening = false;
let mockExternalIsLoading = false;
let mockSetText: ((text: string) => void) | undefined;

const mockStartSpeechRecordingBrowser = jest.fn();
const mockStopSpeechRecordingBrowser = jest.fn();
const mockStartSpeechRecordingExternal = jest.fn();
const mockStopSpeechRecordingExternal = jest.fn();
const mockCancelSpeechRecordingExternal = jest.fn();
const mockSetValue = jest.fn();
const mockReset = jest.fn();
const mockGetValues = jest.fn(() => 'existing draft');
const mockAsk = jest.fn(() => true);

type MockButtonProps = React.ComponentProps<'button'> & {
  label?: string;
  variant?: string;
  size?: string;
  shape?: string;
};

jest.mock('@librechat/client', () => ({
  IconButton: ({
    children,
    label,
    variant: _variant,
    size: _size,
    shape: _shape,
    ...props
  }: MockButtonProps) => (
    <button aria-label={label} {...props}>
      {children}
    </button>
  ),
  TooltipAnchor: ({ render }: { render: React.ReactElement }) => render,
  ListeningIcon: () => <span />,
  Spinner: () => <span />,
  useToastContext: () => ({ showToast: jest.fn() }),
}));

jest.mock('~/hooks/Input/useSpeechToTextBrowser', () => ({
  __esModule: true,
  default: (setText: (text: string) => void) => {
    mockSetText = setText;
    return {
      isListening: mockBrowserIsListening,
      isLoading: false,
      startRecording: mockStartSpeechRecordingBrowser,
      stopRecording: mockStopSpeechRecordingBrowser,
    };
  },
}));

jest.mock('~/hooks/Input/useSpeechToTextExternal', () => ({
  __esModule: true,
  default: (setText: (text: string) => void) => {
    mockSetText = setText;
    return {
      isListening: mockExternalIsListening,
      isLoading: mockExternalIsLoading,
      externalStartRecording: mockStartSpeechRecordingExternal,
      externalStopRecording: mockStopSpeechRecordingExternal,
      cancelRecording: mockCancelSpeechRecordingExternal,
    };
  },
}));

jest.mock('~/hooks/Input/useGetAudioSettings', () => ({
  __esModule: true,
  default: () => ({ speechToTextEndpoint: mockSpeechToTextEndpoint }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useGetAudioSettings: () => ({ speechToTextEndpoint: mockSpeechToTextEndpoint }),
  useSpeechToText: jest.requireActual('~/hooks/Input/useSpeechToText').default,
}));

jest.mock('~/common', () => ({
  ...jest.requireActual('~/common'),
  globalAudioId: 'global-audio',
}));

const dispatchSpeechShortcut = () => {
  const event = new KeyboardEvent('keydown', {
    shiftKey: true,
    altKey: true,
    code: 'KeyL',
    bubbles: true,
    cancelable: true,
  });

  act(() => window.dispatchEvent(event));
  return event;
};

const recorderTree = ({ disabled = false, initialized = true } = {}) => (
  <RecoilRoot initializeState={({ set }) => set(store.speechSettingsInitialized, initialized)}>
    <AudioRecorder
      disabled={disabled}
      ask={mockAsk as never}
      methods={
        {
          setValue: mockSetValue,
          reset: mockReset,
          getValues: mockGetValues,
        } as never
      }
      isSubmitting={false}
    />
  </RecoilRoot>
);

const renderRecorder = (options: { disabled?: boolean; initialized?: boolean } = {}) =>
  render(recorderTree(options));

describe('AudioRecorder speech shortcut', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSpeechToTextEndpoint = 'browser';
    mockBrowserIsListening = false;
    mockExternalIsListening = false;
    mockExternalIsLoading = false;
    mockSetText = undefined;
  });

  it('preserves the existing draft when browser recording starts from the shortcut', () => {
    renderRecorder();

    const event = dispatchSpeechShortcut();
    act(() => mockSetText?.('transcript'));

    expect(mockStartSpeechRecordingBrowser).toHaveBeenCalledTimes(1);
    expect(mockSetValue).toHaveBeenCalledWith('text', 'existing draft transcript', {
      shouldValidate: true,
    });
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not invoke either recorder while the control is disabled', () => {
    renderRecorder({ disabled: true });

    dispatchSpeechShortcut();

    expect(mockStartSpeechRecordingBrowser).not.toHaveBeenCalled();
    expect(mockStopSpeechRecordingBrowser).not.toHaveBeenCalled();
  });

  it('does not start browser recording before speech settings initialization completes', () => {
    renderRecorder({ initialized: false });

    dispatchSpeechShortcut();

    expect(mockStartSpeechRecordingBrowser).not.toHaveBeenCalled();
    expect(mockStartSpeechRecordingExternal).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'com_ui_use_micrphone' })).toBeDisabled();
  });

  it('stops the selected engine from the shortcut', () => {
    mockSpeechToTextEndpoint = 'external';
    mockExternalIsListening = true;
    renderRecorder();

    dispatchSpeechShortcut();

    expect(mockStopSpeechRecordingExternal).toHaveBeenCalledTimes(1);
    expect(mockStopSpeechRecordingBrowser).not.toHaveBeenCalled();
  });

  it('does not stop a recorder while the control is disabled', () => {
    mockSpeechToTextEndpoint = 'external';
    mockExternalIsListening = true;
    renderRecorder({ disabled: true });

    dispatchSpeechShortcut();

    expect(mockStopSpeechRecordingExternal).not.toHaveBeenCalled();
  });

  it('shows the wave and dots, not a spinner, while the recording is transcribed', () => {
    mockSpeechToTextEndpoint = 'external';
    mockExternalIsLoading = true;
    const { container } = renderRecorder();

    expect(screen.getByRole('status')).toHaveTextContent('com_ui_transcribing');
    expect(container.querySelectorAll('#audio-recorder .lc-voice-wave > span')).toHaveLength(5);
    expect(container.querySelectorAll('#audio-recorder .lc-voice-dots > span')).toHaveLength(3);
  });
});

describe('AudioRecorder press to talk', () => {
  let now = 0;

  /** jsdom has no PointerEvent, so pointer events would arrive without `button`. */
  beforeAll(() => {
    if (typeof window.PointerEvent === 'undefined') {
      class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 0;
        }
      }
      window.PointerEvent = TestPointerEvent as typeof PointerEvent;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockSpeechToTextEndpoint = 'browser';
    mockBrowserIsListening = false;
    now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const micButton = () => screen.getByRole('button', { name: 'com_ui_use_micrphone' });

  /** Presses the mic, lets the recorder report it is listening, and waits `heldMs` before letting go. */
  const press = (heldMs: number) => {
    const { rerender } = renderRecorder();
    fireEvent.pointerDown(micButton(), { button: 0, pointerId: 1 });
    mockBrowserIsListening = true;
    rerender(recorderTree());
    now += heldMs;
    fireEvent.pointerUp(micButton(), { button: 0, pointerId: 1 });
    fireEvent.click(micButton(), { detail: 1 });
    return rerender;
  };

  it('records while held and stops on release', () => {
    press(800);

    expect(mockStartSpeechRecordingBrowser).toHaveBeenCalledTimes(1);
    expect(mockStopSpeechRecordingBrowser).toHaveBeenCalledTimes(1);
  });

  it('keeps recording after a quick tap until the next tap', () => {
    press(120);

    expect(mockStartSpeechRecordingBrowser).toHaveBeenCalledTimes(1);
    expect(mockStopSpeechRecordingBrowser).not.toHaveBeenCalled();

    fireEvent.pointerDown(micButton(), { button: 0, pointerId: 1 });
    expect(mockStopSpeechRecordingBrowser).toHaveBeenCalledTimes(1);
  });

  it('still starts and stops from the keyboard', () => {
    const { rerender } = renderRecorder();
    fireEvent.click(micButton(), { detail: 0 });
    expect(mockStartSpeechRecordingBrowser).toHaveBeenCalledTimes(1);

    mockBrowserIsListening = true;
    rerender(recorderTree());
    fireEvent.click(micButton(), { detail: 0 });
    expect(mockStopSpeechRecordingBrowser).toHaveBeenCalledTimes(1);
  });
});

describe('AudioRecorder cancel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSpeechToTextEndpoint = 'external';
    mockExternalIsListening = false;
    mockExternalIsLoading = false;
  });

  const cancelButton = () => screen.queryByRole('button', { name: 'com_ui_voice_cancel' });

  it('shows no cancel button while idle', () => {
    renderRecorder();
    expect(cancelButton()).toBeNull();
  });

  it('cancels the recording instead of stopping it, so nothing is sent', () => {
    mockExternalIsListening = true;
    renderRecorder();

    fireEvent.click(cancelButton() as HTMLElement);

    expect(mockCancelSpeechRecordingExternal).toHaveBeenCalledTimes(1);
    expect(mockStopSpeechRecordingExternal).not.toHaveBeenCalled();
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it('cancels a transcription in progress with Escape', () => {
    mockExternalIsLoading = true;
    renderRecorder();

    expect(cancelButton()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });

    expect(mockCancelSpeechRecordingExternal).toHaveBeenCalledTimes(1);
  });

  it('leaves Escape alone when nothing is recording', () => {
    renderRecorder();
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(mockCancelSpeechRecordingExternal).not.toHaveBeenCalled();
  });

  it('offers no cancel for the browser engine', () => {
    mockSpeechToTextEndpoint = 'browser';
    mockBrowserIsListening = true;
    renderRecorder();
    mockBrowserIsListening = false;

    expect(cancelButton()).toBeNull();
  });
});

describe('AudioRecorder status and stop-and-send', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSpeechToTextEndpoint = 'external';
    mockExternalIsListening = false;
    mockExternalIsLoading = false;
  });

  const statusTree = (
    onStatusChange: (status: string) => void,
    voiceRef: { current: { stopAndSend: () => void } | null },
  ) => (
    <RecoilRoot initializeState={({ set }) => set(store.speechSettingsInitialized, true)}>
      <AudioRecorder
        disabled={false}
        ask={mockAsk as never}
        methods={{ setValue: mockSetValue, reset: mockReset, getValues: mockGetValues } as never}
        isSubmitting={false}
        voiceRef={voiceRef}
        onStatusChange={onStatusChange}
      />
    </RecoilRoot>
  );

  it('says Listening with a timer while recording, then Transcribing', () => {
    const onStatusChange = jest.fn();
    const voiceRef = { current: null };
    mockExternalIsListening = true;
    const { rerender } = render(statusTree(onStatusChange, voiceRef));

    expect(screen.getByText('com_ui_voice_listening')).toBeInTheDocument();
    expect(screen.getByText('0:00')).toBeInTheDocument();
    expect(onStatusChange).toHaveBeenLastCalledWith('listening');

    mockExternalIsListening = false;
    mockExternalIsLoading = true;
    rerender(statusTree(onStatusChange, voiceRef));

    expect(screen.queryByText('com_ui_voice_listening')).toBeNull();
    expect(screen.getByText('com_ui_voice_transcribing')).toBeInTheDocument();
    expect(onStatusChange).toHaveBeenLastCalledWith('transcribing');
  });

  it('lets the send button stop the recording and send it once transcribed', () => {
    const voiceRef: { current: { stopAndSend: () => void } | null } = { current: null };
    mockExternalIsListening = true;
    render(statusTree(jest.fn(), voiceRef));

    act(() => voiceRef.current?.stopAndSend());

    expect(mockStopSpeechRecordingExternal).toHaveBeenCalledWith({ send: true });
  });
});
