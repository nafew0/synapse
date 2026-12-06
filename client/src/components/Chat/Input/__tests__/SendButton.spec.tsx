import React from 'react';
import { useForm } from 'react-hook-form';
import { fireEvent, render, screen } from '@testing-library/react';
import SendButton from '../SendButton';

jest.mock('@librechat/client', () => ({
  TooltipAnchor: ({ render }: { render: React.ReactElement }) => render,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

function Harness({ onVoiceSend, text = '' }: { onVoiceSend?: () => void; text?: string }) {
  const { control } = useForm<{ text: string }>({ defaultValues: { text } });
  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <SendButton control={control} disabled={false} onVoiceSend={onVoiceSend} />
    </form>
  );
}

describe('SendButton while the mic records', () => {
  it('is off with an empty box when nothing is recording', () => {
    render(<Harness />);
    expect(screen.getByTestId('send-button')).toBeDisabled();
  });

  it('works with an empty box while recording and stops the recording instead of submitting', () => {
    const onVoiceSend = jest.fn();
    render(<Harness onVoiceSend={onVoiceSend} />);
    const button = screen.getByRole('button', { name: 'com_ui_voice_stop_and_send' });

    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('type', 'button');
    fireEvent.click(button);
    expect(onVoiceSend).toHaveBeenCalledTimes(1);
  });
});
