import { formatSpecSchema } from '../src/formats';

const layout = (page: object, spacer: number) => ({
  kind: 'docx-layout',
  page,
  letterhead: { lines: [{ text: 'Name', sizePt: 60 }] },
  blocks: [{ kind: 'spacer', mm: spacer }],
  fields: {},
});

describe('formatSpecSchema measures', () => {
  it('replaces an out-of-range body size with the default and clamps other measures', () => {
    const parsed = formatSpecSchema.parse(layout({ sizePt: 18, marginsMm: [2, 20, 20, 90] }, 0));
    if (parsed.kind !== 'docx-layout') {
      throw new Error('expected a Word layout');
    }
    expect(parsed.page.sizePt).toBe(12);
    expect(parsed.page.marginsMm).toEqual([5, 20, 20, 50]);
    expect(parsed.letterhead.lines[0].sizePt).toBe(36);
    expect(parsed.blocks[0]).toEqual({ kind: 'spacer', mm: 1 });
  });

  it('keeps measures in range and still rejects what is not a number', () => {
    const parsed = formatSpecSchema.parse(layout({ sizePt: 11 }, 10));
    expect(parsed.kind === 'docx-layout' && parsed.page.sizePt).toBe(11);
    expect(formatSpecSchema.safeParse(layout({ sizePt: 'big' }, 10)).success).toBe(false);
  });
});
