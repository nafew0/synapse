import { act, render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Provider } from 'jotai';
import * as RadixToast from '@radix-ui/react-toast';
import type { TShowToast } from '~/common';
import { Toast } from './Toast';
import { useToast } from '~/hooks';

let show: (toast: TShowToast) => void = () => undefined;

function Harness() {
  const { showToast } = useToast(0);
  show = showToast;
  return (
    <RadixToast.Provider>
      <Toast />
      <RadixToast.Viewport />
    </RadixToast.Provider>
  );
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

  it('keeps the solid filled bar by default', () => {
    const root = open({ message: 'Saved', status: 'warning' });
    expect(root).toHaveClass('bg-status-warning-strong', 'font-bold');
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
    expect(root).not.toHaveClass('bg-status-warning-strong', 'font-bold');
    expect(screen.getByRole('button', { name: 'com_ui_close' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
