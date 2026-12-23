import React from 'react';
import { render, screen } from 'test/layout-test-utils';
import MessageMarks from '../MessageMarks';

describe('MessageMarks', () => {
  it('renders nothing without comments', () => {
    render(<MessageMarks marks={[]} />);
    expect(screen.queryByTestId('message-marks')).not.toBeInTheDocument();
  });

  it('numbers each comment and shows its part and note, as text', () => {
    render(
      <MessageMarks
        marks={[
          { kind: 'cells', label: 'Sheet1!B2:D9', note: 'Round these' },
          { kind: 'cells', label: 'Sheet1!A1', note: '<b>Bold</b>' },
          { kind: 'cells' },
        ]}
      />,
    );
    expect(screen.getByRole('list', { name: 'Comments on the file' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '1Sheet1!B2:D9Round these',
      '2Sheet1!A1<b>Bold</b>',
      '3',
    ]);
  });
});
