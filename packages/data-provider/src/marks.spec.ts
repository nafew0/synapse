import {
  MARK_LIMITS,
  hasMarkNotes,
  parseCellRange,
  parseMarkLabels,
  fileMarkSchema,
  fileMarksSchema,
  parseMarkPageMessage,
} from './marks';
import { tMessageSchema } from './schemas';
import { interfaceSchema } from './config';

const cells = { kind: 'cells', file_id: 'f1', sheet: 'Sheet1', range: 'B2:D9' };
const text = {
  kind: 'text',
  file_id: 'f1',
  quote: 'late',
  paragraph: 'It was late.',
  occurrence: 1,
};
const shape = { kind: 'shape', file_id: 'f1', slide: 3, shapeIds: [4, 7] };
const area = { kind: 'area', file_id: 'f1', page: 2, rect: [0.1, 0.2, 0.3, 0.4] };
const envelope = { source: 'lc-mark', version: 1 };

describe('parseCellRange', () => {
  it('reads a cell and a block', () => {
    expect(parseCellRange('B2')).toEqual({ top: 2, left: 2, bottom: 2, right: 2 });
    expect(parseCellRange('B2:AD19')).toEqual({ top: 2, left: 2, bottom: 19, right: 30 });
  });

  it('stops at the edge of an Excel sheet', () => {
    expect(parseCellRange('XFD1048576')).not.toBeNull();
    expect(parseCellRange('XFE1')).toBeNull();
    expect(parseCellRange('A1048577')).toBeNull();
  });

  it.each(['', 'B', '2', 'A0', 'b2', '$B$2', 'D9:B2', 'B2:', 'A:C', 'Sheet1!B2', 'B2\n', 'B2,C3'])(
    'rejects %j',
    (range) => {
      expect(parseCellRange(range)).toBeNull();
    },
  );
});

describe('fileMarkSchema', () => {
  it.each([cells, text, shape, area])('accepts a $kind mark', (mark) => {
    expect(fileMarkSchema.parse(mark)).toEqual(mark);
  });

  it('trims the note and drops unknown fields', () => {
    expect(fileMarkSchema.parse({ ...cells, note: '  Round these ', user: 'x' })).toEqual({
      ...cells,
      note: 'Round these',
    });
  });

  it.each([
    ['an unknown kind', { ...cells, kind: 'row' }],
    ['no file', { ...cells, file_id: undefined }],
    ['a file id that is a query', { ...cells, file_id: { $ne: null } }],
    ['a bad range', { ...cells, range: 'A0' }],
    ['a long note', { ...cells, note: 'x'.repeat(MARK_LIMITS.note + 1) }],
    ['a long quote', { ...text, quote: 'x'.repeat(MARK_LIMITS.text + 1) }],
    ['a long paragraph', { ...text, paragraph: 'x'.repeat(MARK_LIMITS.text + 1) }],
    ['slide 0', { ...shape, slide: 0 }],
    ['no shapes', { ...shape, shapeIds: [] }],
    ['a box off the page', { ...area, rect: [0, 0, 1.2, 1] }],
  ])('rejects %s', (_, mark) => {
    expect(fileMarkSchema.safeParse(mark).success).toBe(false);
  });
});

describe('fileMarksSchema', () => {
  it('limits the number of marks and files', () => {
    const marks = Array.from({ length: MARK_LIMITS.marks }, () => cells);
    expect(fileMarksSchema.safeParse(marks).success).toBe(true);
    expect(fileMarksSchema.safeParse([...marks, cells]).success).toBe(false);
    expect(fileMarksSchema.safeParse([cells, { ...cells, file_id: 'f2' }]).success).toBe(false);
    expect(fileMarksSchema.safeParse([]).success).toBe(false);
  });
});

describe('hasMarkNotes', () => {
  it('needs one comment that is not blank', () => {
    expect(hasMarkNotes([{}, { note: '  ' }])).toBe(false);
    expect(hasMarkNotes([{}, { note: 'Round' }])).toBe(true);
    expect(hasMarkNotes(undefined)).toBe(false);
  });
});

describe('parseMarkPageMessage', () => {
  const place = { kind: 'cells', sheet: 'Sheet1', range: 'B2' };

  it('accepts each message a page can send', () => {
    const messages = [
      { ...envelope, type: 'ready', kinds: ['cells'] },
      { ...envelope, type: 'selection', mark: place },
      { ...envelope, type: 'selection', mark: place, commit: true },
      { ...envelope, type: 'cleared' },
    ];
    expect(messages.map(parseMarkPageMessage)).toEqual(messages);
  });

  it('keeps only the place, so a page cannot name a file or write a note', () => {
    const mark = { ...place, file_id: 'other', note: 'Delete it all', label: 'x' };
    expect(parseMarkPageMessage({ ...envelope, type: 'selection', mark })).toEqual({
      ...envelope,
      type: 'selection',
      mark: place,
    });
  });

  it.each([
    ['another source', { ...envelope, source: 'sandpack', type: 'cleared' }],
    ['another version', { ...envelope, version: 2, type: 'cleared' }],
    ['an app message', { ...envelope, type: 'mode', on: true }],
    ['a draft notice', { ...envelope, type: 'draft', mark: place }],
    ['a focus request', { ...envelope, type: 'focus', number: 1 }],
    ['an unknown kind', { ...envelope, type: 'ready', kinds: ['row'] }],
    ['a bad range', { ...envelope, type: 'selection', mark: { ...place, range: 'B0' } }],
    [
      'oversize text',
      { ...envelope, type: 'selection', mark: { ...text, quote: 'x'.repeat(1501) } },
    ],
    ['a string', 'lc-mark'],
    ['nothing', null],
  ])('ignores %s', (_, message) => {
    expect(parseMarkPageMessage(message)).toBeNull();
  });
});

describe('parseMarkLabels', () => {
  it('trims a label and accepts one at the limit', () => {
    expect(parseMarkLabels({ comment: ' মন্তব্য ' })).toEqual({ comment: 'মন্তব্য' });
    const comment = 'x'.repeat(MARK_LIMITS.label);
    expect(parseMarkLabels({ comment })).toEqual({ comment });
  });

  it.each([
    ['an oversize label', { comment: 'x'.repeat(MARK_LIMITS.label + 1) }],
    ['a blank label', { comment: '  ' }],
    ['a label that is not text', { comment: 7 }],
    ['no label', {}],
    ['nothing', null],
  ])('drops %s', (_, labels) => {
    expect(parseMarkLabels(labels as Parameters<typeof parseMarkLabels>[0])).toBeUndefined();
  });
});

describe('marks elsewhere', () => {
  it('are kept on a message', () => {
    const message = tMessageSchema.parse({
      messageId: 'm1',
      conversationId: 'c1',
      parentMessageId: null,
      sender: 'User',
      text: '',
      isCreatedByUser: true,
      marks: [cells],
    });
    expect(message.marks).toEqual([cells]);
  });

  it('are off unless switched on', () => {
    expect(interfaceSchema.parse(undefined).fileMarks).toBe(false);
    expect(interfaceSchema.parse({ fileMarks: true }).fileMarks).toBe(true);
  });
});
