import {
  findDrafts,
  getDraftBody,
  markDraftEdited,
  replaceDraftBody,
  findMessageDrafts,
  getDraftBodyError,
  parseDraftAttributes,
} from './drafts';

const letter = [
  'Here is your application.',
  '',
  ':::draft{kind="application" title="Leave application"}',
  'To',
  'The Head of Department',
  '',
  'I need **three days** of leave.',
  ':::',
  '',
  'Tell me if the dates change.',
].join('\n');

describe('findDrafts', () => {
  it('finds a closed draft with its body and attributes', () => {
    const [draft] = findDrafts(letter);
    expect(draft.closed).toBe(true);
    expect(getDraftBody(letter, draft)).toBe(
      'To\nThe Head of Department\n\nI need **three days** of leave.',
    );
    expect(draft.attributes).toEqual({
      kind: 'application',
      title: 'Leave application',
      subject: undefined,
      edited: false,
    });
    expect(letter.slice(draft.closeStart, draft.end)).toBe(':::');
  });

  it('numbers several drafts in order', () => {
    const text = ':::draft{title="A"}\nfirst\n:::\n\n:::draft{title="B"}\nsecond\n:::';
    expect(findDrafts(text).map((draft) => getDraftBody(text, draft))).toEqual(['first', 'second']);
  });

  it('ignores a draft written inside a code fence', () => {
    const text = '```md\n:::draft\nexample\n:::\n```\n\n:::draft\nreal\n:::';
    const drafts = findDrafts(text);
    expect(drafts).toHaveLength(1);
    expect(getDraftBody(text, drafts[0])).toBe('real');
  });

  it('does not close on a marker inside a code fence or a nested container', () => {
    const text = ':::draft\n```\n:::\n```\n:::note\ninner\n:::\nafter\n:::\ntail';
    const [draft] = findDrafts(text);
    expect(getDraftBody(text, draft)).toBe('```\n:::\n```\n:::note\ninner\n:::\nafter');
    expect(text.slice(draft.end)).toBe('\ntail');
  });

  it('reports a draft that is still streaming as open', () => {
    const text = 'Intro\n:::draft{kind="email"}\nDear Sir,\nThank';
    const [draft] = findDrafts(text);
    expect(draft.closed).toBe(false);
    expect(getDraftBody(text, draft)).toBe('Dear Sir,\nThank');
  });

  it('does not treat other directives or inline mentions as drafts', () => {
    expect(findDrafts(':::artifact{type="x"}\ncode\n:::\nuse :::draft here')).toEqual([]);
    expect(findDrafts(':::drafting\nnot a draft\n:::')).toEqual([]);
  });

  it('reads an empty body as empty', () => {
    const [draft] = findDrafts(':::draft\n:::');
    expect(getDraftBody(':::draft\n:::', draft)).toBe('');
  });
});

describe('parseDraftAttributes', () => {
  it('reads quoted, single-quoted, bare and boolean attributes', () => {
    expect(parseDraftAttributes(`kind=email subject='Order 12' edited`)).toEqual({
      kind: 'email',
      title: undefined,
      subject: 'Order 12',
      edited: true,
    });
  });

  it('falls back to other for an unknown kind', () => {
    expect(parseDraftAttributes('kind="memo"').kind).toBe('other');
    expect(parseDraftAttributes(undefined).kind).toBe('other');
  });
});

describe('findMessageDrafts', () => {
  it('numbers drafts across text parts and skips other parts', () => {
    const drafts = findMessageDrafts({
      text: ':::draft\nignored, content wins\n:::',
      content: [
        { type: 'text', text: ':::draft\none\n:::' },
        { type: 'tool_call' },
        { type: 'think', text: ':::draft\nthinking\n:::' },
        { type: 'text', text: 'between\n:::draft\ntwo\n:::' },
      ],
    });
    expect(
      drafts.map((draft) => [draft.source, draft.source === 'content' && draft.partIndex]),
    ).toEqual([
      ['content', 0],
      ['content', 3],
    ]);
    expect(drafts.map((draft) => getDraftBody(draft.text, draft))).toEqual(['one', 'two']);
  });

  it('reads the text field when there is no content array', () => {
    const drafts = findMessageDrafts({ text: letter });
    expect(drafts).toHaveLength(1);
    expect(drafts[0].source).toBe('text');
  });
});

describe('getDraftBodyError', () => {
  it('refuses a blank body and a line that would end the draft', () => {
    expect(getDraftBodyError('  \n ')).toBe('empty');
    expect(getDraftBodyError('Dear Sir,\n:::\nmore')).toBe('marker');
    expect(getDraftBodyError('Dear Sir,\n:::note')).toBe('marker');
    expect(getDraftBodyError('Ratio 3:1 and a :::: inline')).toBeNull();
  });
});

describe('markDraftEdited', () => {
  it.each([
    [':::draft{kind="letter"}', ':::draft{kind="letter" edited="true"}'],
    [':::draft{}', ':::draft{edited="true"}'],
    [':::draft', ':::draft{edited="true"}'],
    [':::draft{edited="false" kind=email}', ':::draft{edited="true" kind=email}'],
    [':::draft{kind="letter" edited}', ':::draft{kind="letter" edited="true"}'],
    [':::draft{title="edited copy"}', ':::draft{title="edited copy" edited="true"}'],
  ])('marks %s', (line, expected) => {
    expect(markDraftEdited(line)).toBe(expected);
    expect(findDrafts(`${expected}\nbody\n:::`)[0].attributes.edited).toBe(true);
  });
});

describe('replaceDraftBody', () => {
  it('replaces only the body and marks the draft edited', () => {
    const [draft] = findDrafts(letter);
    const result = replaceDraftBody(
      letter,
      draft,
      getDraftBody(letter, draft),
      'To\nThe Registrar\n\nI need two days of leave.\n',
    );
    expect(result).toBe(
      [
        'Here is your application.',
        '',
        ':::draft{kind="application" title="Leave application" edited="true"}',
        'To',
        'The Registrar',
        '',
        'I need two days of leave.',
        ':::',
        '',
        'Tell me if the dates change.',
      ].join('\n'),
    );
    const [saved] = findDrafts(result ?? '');
    expect(saved.attributes.edited).toBe(true);
  });

  it('refuses a stale original', () => {
    const [draft] = findDrafts(letter);
    expect(replaceDraftBody(letter, draft, 'To\nSomeone else', 'new')).toBeNull();
  });

  it('refuses a draft that is still streaming', () => {
    const text = ':::draft\nDear Sir,';
    const [draft] = findDrafts(text);
    expect(replaceDraftBody(text, draft, 'Dear Sir,', 'Dear Madam,')).toBeNull();
  });

  it('accepts an original sent with a trailing newline and normalises CRLF', () => {
    const text = ':::draft\nold\n:::';
    const [draft] = findDrafts(text);
    expect(replaceDraftBody(text, draft, 'old\n', 'line one\r\nline two')).toBe(
      ':::draft{edited="true"}\nline one\nline two\n:::',
    );
  });

  it('fills an empty draft', () => {
    const text = ':::draft\n:::';
    const [draft] = findDrafts(text);
    expect(replaceDraftBody(text, draft, '', 'Now written')).toBe(
      ':::draft{edited="true"}\nNow written\n:::',
    );
  });
});
