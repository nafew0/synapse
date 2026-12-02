import type { PageLine } from './read';
import { groupLines } from './read';

const piece = (text: string, x0: number, x1: number, baseline: number, height = 10): PageLine => ({
  text,
  box: [x0, baseline - height, x1, baseline],
});

describe('groupLines', () => {
  it('joins pieces on one baseline left to right, top line first', () => {
    const lines = groupLines([
      piece('দ্বিতীয়', 50, 90, 140),
      piece('অফিস', 50, 80, 100),
      piece('আদেশ', 83, 120, 101),
    ]);
    expect(lines).toEqual([
      { text: 'অফিস আদেশ', box: [50, 90, 120, 101] },
      { text: 'দ্বিতীয়', box: [50, 130, 90, 140] },
    ]);
  });

  it('cuts a line at a wide gap, so table cells and a date beside a memo number stay apart', () => {
    const lines = groupLines([
      piece('স্মারক নং ৯১৬৮', 50, 200, 100),
      piece('তারিখ: ১৬/০৯/২০২৬', 400, 520, 100),
    ]);
    expect(lines.map((line) => line.text)).toEqual(['স্মারক নং ৯১৬৮', 'তারিখ: ১৬/০৯/২০২৬']);
  });

  it('keeps a word split into touching pieces whole and drops empty pieces', () => {
    const lines = groupLines([
      piece('Regis', 50, 80, 100),
      piece('trar', 80, 100, 100),
      piece(' ', 100, 103, 100),
    ]);
    expect(lines.map((line) => line.text)).toEqual(['Registrar']);
  });
});
