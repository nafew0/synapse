import { render, screen } from '@testing-library/react';
import type { Dictation } from '~/hooks/Input/useDictation';
import { VoiceStatus } from '../Voice';

const dictation = (state: Partial<Dictation>) =>
  ({ active: false, transcribing: false, elapsed: 0, ...state }) as Dictation;

describe('VoiceStatus', () => {
  it('says "Listening…" with the elapsed time while recording', () => {
    const { container } = render(
      <VoiceStatus dictation={dictation({ active: true })} elapsed="0:07" />,
    );
    expect(screen.getByText('Listening…')).toBeInTheDocument();
    expect(screen.getByText('0:07')).toBeInTheDocument();
    expect(container.querySelectorAll('.lc-voice-status-dot')).toHaveLength(1);
  });

  it('says "Transcribing…" with dots and no clock once the recording stops', () => {
    const { container } = render(
      <VoiceStatus dictation={dictation({ transcribing: true })} elapsed="0:07" />,
    );
    expect(screen.getByText('Transcribing…')).toBeInTheDocument();
    expect(screen.queryByText('0:07')).not.toBeInTheDocument();
    expect(container.querySelector('.lc-voice-dots')).not.toBeNull();
  });

  it('shows nothing at rest', () => {
    const { container } = render(<VoiceStatus dictation={dictation({})} elapsed="0:00" />);
    expect(container).toBeEmptyDOMElement();
  });
});
