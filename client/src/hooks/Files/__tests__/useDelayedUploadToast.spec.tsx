import React from 'react';
import { RecoilRoot } from 'recoil';
import { megabyte } from 'librechat-data-provider';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  getUploadDelay,
  getPreparationDelay,
  useDelayedUploadToast,
} from '../useDelayedUploadToast';

const mockShowToast = jest.fn();

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

const wrapper = ({ children }: { children: ReactNode }) => <RecoilRoot>{children}</RecoilRoot>;

const SIZE = 30 * megabyte;

describe('useDelayedUploadToast', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockShowToast.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows an info notice when the bytes take longer than usual to send', () => {
    const { result } = renderHook(() => useDelayedUploadToast(), { wrapper });

    act(() => result.current.startUploadTimer('f1', 'big.pdf', SIZE));
    act(() => jest.advanceTimersByTime(getUploadDelay(SIZE)));

    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ status: 'info' }));
  });

  it('shows a gentle preparation notice when one server stage runs long', () => {
    const { result } = renderHook(() => useDelayedUploadToast(), { wrapper });

    act(() => result.current.startUploadTimer('f1', 'big.pdf', SIZE));
    act(() => result.current.markUploadStage('f1', 'reading'));
    act(() => jest.advanceTimersByTime(getPreparationDelay(SIZE) - 1));
    expect(mockShowToast).not.toHaveBeenCalled();

    act(() => jest.advanceTimersByTime(1));
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    const [notice] = mockShowToast.mock.calls[0];
    expect(notice.status).toBe('info');
    expect(notice.message).toContain('big.pdf');
  });

  it('restarts the wait on each new stage', () => {
    const { result } = renderHook(() => useDelayedUploadToast(), { wrapper });

    act(() => result.current.startUploadTimer('f1', 'big.pdf', SIZE));
    act(() => result.current.markUploadStage('f1', 'reading'));
    act(() => jest.advanceTimersByTime(getPreparationDelay(SIZE) - 1000));
    act(() => result.current.markUploadStage('f1', 'indexing'));
    act(() => jest.advanceTimersByTime(getPreparationDelay(SIZE) - 1000));

    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it('stays silent once the file is ready or the upload ends', () => {
    const { result } = renderHook(() => useDelayedUploadToast(), { wrapper });

    act(() => result.current.startUploadTimer('f1', 'a.pdf', SIZE));
    act(() => result.current.markUploadStage('f1', 'reading'));
    act(() => result.current.markUploadStage('f1', 'ready'));
    act(() => result.current.startUploadTimer('f2', 'b.pdf', SIZE));
    act(() => result.current.clearUploadTimer('f2'));
    act(() => result.current.markUploadStage('f2', 'reading'));
    act(() => jest.advanceTimersByTime(10 * 60 * 1000));

    expect(mockShowToast).not.toHaveBeenCalled();
  });
});
