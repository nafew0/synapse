import { act, render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Provider } from 'jotai';
import type { TShowToast } from '~/common';
import { useToast } from '~/hooks';
import { Toaster } from './Toast';

let show: (toast: TShowToast) => void = () => undefined;

function Harness() {
  const { showToast } = useToast(0);
  show = showToast;
  return <Toaster />;
}

describe('Toast tone', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const open = (toast: TShowToast) => {
    render(
      <Provider>
        <Harness />
      </Provider>,
    );
    act(() => {
      show(toast);
      jest.advanceTimersByTime(1);
    });
    return screen.getByText(toast.message).closest('.alert-root') as HTMLElement;
  };

  it('keeps the standard card, without a tint or a close button, by default', () => {
    const root = open({ message: 'Saved', status: 'warning' });
    expect(root).toHaveClass('bg-surface-popover', 'border-border-medium');
    expect(root).not.toHaveClass('bg-status-warning-subtle');
    expect(screen.queryByRole('button', { name: 'com_ui_close' })).not.toBeInTheDocument();
  });

  it('shows an action on a standard card and closes the toast once it is used', () => {
    const onClick = jest.fn();
    open({ message: 'Failed', status: 'error', action: { label: 'Report an issue', onClick } });

    fireEvent.click(screen.getByRole('button', { name: 'Report an issue' }));
    act(() => jest.advanceTimersByTime(500));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Failed')).not.toBeInTheDocument();
  });

  it('shows a soft tinted warning with a close button and a working action', () => {
    const onClick = jest.fn();
    const root = open({
      message: "Couldn't turn that into text.",
      status: 'warning',
      tone: 'soft',
      action: { label: 'Try again', onClick },
    });

    expect(root).toHaveClass('bg-status-warning-subtle', 'text-text-primary');
    expect(root).not.toHaveClass('bg-surface-popover');
    expect(screen.getByRole('button', { name: 'com_ui_close' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
