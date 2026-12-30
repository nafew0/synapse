import React from 'react';
import { RecoilRoot } from 'recoil';
import { LocalStorageKeys } from 'librechat-data-provider';
import type { FileMark } from 'librechat-data-provider';
import { fireEvent, render, screen } from 'test/layout-test-utils';
import PendingMarkChips from '../PendingMarkChips';
import store from '~/store';

const CONVO_ID = 'convo-1';
const STORAGE_KEY = `${LocalStorageKeys.PENDING_MARKS}${CONVO_ID}`;
const mark = (range: string, note: string): FileMark => ({
  kind: 'cells',
  sheet: 'Sheet1',
  range,
  note,
  file_id: 'file-1',
  label: `Sheet1!${range}`,
});

const renderChips = (marks?: FileMark[]) =>
  render(
    <RecoilRoot
      initializeState={({ set }) => {
        if (marks) {
          set(store.pendingMarksByConvoId(CONVO_ID), marks);
        }
      }}
    >
      <PendingMarkChips conversationId={CONVO_ID} />
    </RecoilRoot>,
  );

describe('PendingMarkChips', () => {
  beforeEach(() => localStorage.clear());

  it('renders nothing when no comment waits', () => {
    renderChips();
    expect(screen.queryByTestId('pending-mark-chips')).not.toBeInTheDocument();
  });

  it('shows a chip per comment and removes the one asked for', () => {
    renderChips([mark('B2', 'Bold'), mark('C3', 'Blue')]);
    expect(screen.getAllByRole('listitem').map((chip) => chip.textContent)).toEqual([
      '1Sheet1!B2Bold',
      '2Sheet1!C3Blue',
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }));
    expect(screen.getAllByRole('listitem').map((chip) => chip.textContent)).toEqual([
      '1Sheet1!C3Blue',
    ]);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toEqual([mark('C3', 'Blue')]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }));
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('shows a Word comment by its quote, with the whole quote at hand', () => {
    const quote = 'a quote that is longer than what its label shows';
    renderChips([
      {
        kind: 'text',
        quote,
        paragraph: quote,
        occurrence: 1,
        note: 'Shorter',
        file_id: 'file-1',
        label: '“a quote that is…”',
      },
    ]);
    expect(screen.getByText('“a quote that is…”')).toHaveAttribute('title', quote);
  });

  it('brings comments back after a reload', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([mark('B2', 'Bold')]));
    renderChips();
    expect(screen.getByRole('listitem')).toHaveTextContent('Bold');
  });

  it.each(['not json', '{}', JSON.stringify([{ kind: 'cells', range: 'zz' }])])(
    'ignores saved data it cannot use: %s',
    (saved) => {
      localStorage.setItem(STORAGE_KEY, saved);
      renderChips();
      expect(screen.queryByTestId('pending-mark-chips')).not.toBeInTheDocument();
    },
  );
});
