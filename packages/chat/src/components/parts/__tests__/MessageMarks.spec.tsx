/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { initEnglish } from '../../../__fixtures__/i18n';
import MessageMarks from '../MessageMarks';

beforeAll(initEnglish);

describe('MessageMarks', () => {
  it('renders nothing without comments', () => {
    render(<MessageMarks marks={[]} />);
    expect(screen.queryByTestId('message-marks')).not.toBeInTheDocument();
  });

  it('shows a Word comment by its quote, with the whole quote at hand', () => {
    render(
      <MessageMarks
        marks={[
          { kind: 'text', label: '“within 30…”', quote: 'within 30 days', note: 'Shorter' },
          { kind: 'text', label: '“shared”' },
        ]}
      />,
    );
    expect(screen.getByText('“within 30…”')).toHaveAttribute('title', 'within 30 days');
    expect(screen.getByText('“shared”')).toHaveAttribute('title', '“shared”');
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

  it('names an area of a picture itself until the server has', () => {
    render(
      <MessageMarks
        marks={[
          { kind: 'area', note: 'Red' },
          { kind: 'area', label: 'Area two', note: 'Blue' },
        ]}
      />,
    );
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '1Area 1Red',
      '2Area twoBlue',
    ]);
  });
});
