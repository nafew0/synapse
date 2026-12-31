/**
 * @jest-environment jsdom
 */
import React from 'react';
import { Provider, createStore } from 'jotai';
import { LocalStorageKeys } from 'librechat-data-provider';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { FileMark } from 'librechat-data-provider';
import { clearPendingComposerContext, pendingMarksByConvoId } from '../../../react/composer';
import { initEnglish } from '../../../__fixtures__/i18n';
import useComposerItems from '../../../react/items';
import Tray from '../Tray';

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

function Composer({ includeMarks }: { includeMarks: boolean }) {
  return (
    <Tray
      items={useComposerItems(CONVO_ID, true, includeMarks)}
      files={new Map()}
      setFiles={jest.fn()}
      setFilesLoading={jest.fn()}
      abortUpload={jest.fn()}
      index={0}
      isPastedTextFile={() => false}
      isPasteActionPending={() => false}
      onEditPastedText={jest.fn()}
      onMovePastedTextInline={jest.fn()}
    />
  );
}

function setup(marks?: FileMark[], includeMarks = true) {
  const store = createStore();
  if (marks) {
    store.set(pendingMarksByConvoId(CONVO_ID), marks);
  }
  render(
    <Provider store={store}>
      <Composer includeMarks={includeMarks} />
    </Provider>,
  );
  return store;
}

const chips = () => screen.queryAllByTestId('composer-chip-mark').map((chip) => chip.textContent);

describe('file comments waiting in the composer', () => {
  beforeAll(() => initEnglish());
  beforeEach(() => {
    localStorage.clear();
    pendingMarksByConvoId.remove(CONVO_ID);
  });

  it('shows a chip per comment and removes the one asked for', () => {
    setup([mark('B2', 'Bold'), mark('C3', 'Blue')]);
    expect(chips()).toEqual(['1. Sheet1!B2: Bold', '2. Sheet1!C3: Blue']);

    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }));
    expect(chips()).toEqual(['1. Sheet1!C3: Blue']);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toEqual([mark('C3', 'Blue')]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }));
    expect(chips()).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('names an area of a picture by its number', () => {
    setup([
      { kind: 'area', page: 1, rect: [0, 0, 0.5, 0.5], note: 'Make it red', file_id: 'file-1' },
    ]);
    expect(chips()).toEqual(['1. Area 1: Make it red']);
  });

  it('shows none where the model takes no comments, and keeps them', () => {
    const store = setup([mark('B2', 'Bold')], false);
    expect(chips()).toEqual([]);
    expect(store.get(pendingMarksByConvoId(CONVO_ID))).toHaveLength(1);
  });

  it('brings comments back after a reload', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([mark('B2', 'Bold')]));
    setup();
    expect(chips()).toEqual(['1. Sheet1!B2: Bold']);
  });

  it.each(['not json', '{}', JSON.stringify([{ kind: 'cells', range: 'zz' }])])(
    'ignores saved data it cannot use: %s',
    (saved) => {
      localStorage.setItem(STORAGE_KEY, saved);
      setup();
      expect(chips()).toEqual([]);
    },
  );

  it('forgets them when the session ends', () => {
    const store = setup([mark('B2', 'Bold')]);
    clearPendingComposerContext(store, new Set());
    expect(store.get(pendingMarksByConvoId(CONVO_ID))).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});
