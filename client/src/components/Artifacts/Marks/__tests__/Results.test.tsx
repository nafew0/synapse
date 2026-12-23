import type { FileVersionCheckSkip, FileVersionInfo } from 'librechat-data-provider';
import { fireEvent, render, screen, within } from 'test/layout-test-utils';
import Results from '../Results';

const CLEAN = 'Nothing else in the file changed.';

const version: FileVersionInfo = {
  version: 2,
  marks: [
    {
      kind: 'cells',
      sheet: 'Sheet1',
      range: 'B2',
      label: 'Sheet1!B2',
      note: 'Bold',
      result: 'done',
    },
    {
      kind: 'cells',
      sheet: 'Sheet1',
      range: 'C3',
      label: 'Sheet1!C3',
      note: 'Blue',
      result: 'unchanged',
    },
  ],
  changes: [{ what: 'look', mark: 1, label: 'Sheet1!B2', outside: false }],
  check: { status: 'done' },
};

const setup = (overrides: Partial<FileVersionInfo> = {}) => {
  const onShow = jest.fn();
  render(
    <Results version={{ ...version, ...overrides }} marks={version.marks ?? []} onShow={onShow} />,
  );
  return { onShow, rows: screen.getAllByRole('button') };
};

describe('Results', () => {
  it('says for each comment whether it was done, and that nothing else changed', () => {
    const { rows, onShow } = setup();
    expect(rows[0]).toHaveTextContent('1Sheet1!B2BoldDone');
    expect(rows[1]).toHaveTextContent('2Sheet1!C3BlueNo change made');
    expect(screen.getByRole('status')).toHaveTextContent(CLEAN);
    expect(screen.queryByText('Also changed')).not.toBeInTheDocument();

    fireEvent.click(rows[1]);
    expect(onShow).toHaveBeenCalledWith(1);
  });

  it('waits for the check without giving outcomes', () => {
    const { rows } = setup({ check: { status: 'pending' }, changes: undefined });
    expect(screen.getByRole('status')).toHaveTextContent('Checking what changed…');
    expect(rows[0]).toHaveTextContent(/Bold$/);
  });

  it.each<[FileVersionCheckSkip, RegExp]>([
    ['too_large', /not checked.*too large/],
    ['unsupported', /not checked.*not supported/],
    ['unreadable', /not checked.*could not be read/],
    ['timeout', /not checked.*too long/],
    ['no_previous', /not checked.*no earlier version/],
    ['failed', /could not be checked/],
  ])('never calls a check skipped as %s clean', (reason, text) => {
    const { rows } = setup({ check: { status: 'skipped', reason }, changes: [] });
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(screen.queryByText(CLEAN)).not.toBeInTheDocument();
    expect(rows[0]).toHaveTextContent(/Bold$/);
  });

  it('does not call a version without a check, or with a partial one, clean', () => {
    const { unmount } = render(
      <Results version={{ ...version, check: undefined }} marks={[]} onShow={jest.fn()} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('could not be checked');
    unmount();

    setup({ check: { status: 'done', truncated: true } });
    expect(screen.getByRole('status')).toHaveTextContent('there may be other changes');
    expect(screen.queryByText(CLEAN)).not.toBeInTheDocument();
  });

  it('lists only the changes outside the comments, and how many are left out', () => {
    setup({
      changes: [
        ...(version.changes ?? []),
        { what: 'formula', label: 'Sheet1!F9', outside: true },
        { what: 'object', label: 'a chart on Sheet1', outside: true },
      ],
      check: { status: 'done', more: 9, moreOutside: 4 },
    });
    const items = within(screen.getByRole('region', { name: 'Also changed' })).getAllByRole(
      'listitem',
    );
    expect(items.map((item) => item.textContent)).toEqual([
      'Formula changedSheet1!F9',
      'Chart, picture or other object changeda chart on Sheet1',
      'and 4 more',
    ]);
    expect(screen.queryByText(CLEAN)).not.toBeInTheDocument();
  });

  it('words the changes a Word document can have', () => {
    setup({
      changes: (['text', 'added', 'removed', 'setting'] as const).map((what) => ({
        what,
        label: what,
        outside: true,
      })),
    });
    const items = within(screen.getByRole('region', { name: 'Also changed' })).getAllByRole(
      'listitem',
    );
    expect(items.map((item) => item.textContent)).toEqual([
      'Wording changedtext',
      'New part addedadded',
      'Part removedremoved',
      'Settings changedsetting',
    ]);
  });

  it('warns when every outside change was left out of the list', () => {
    setup({ check: { status: 'done', moreOutside: 3 } });
    expect(screen.getByRole('region', { name: 'Also changed' })).toHaveTextContent('and 3 more');
    expect(screen.queryByText(CLEAN)).not.toBeInTheDocument();
  });
});
