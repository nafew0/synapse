import { MEMORY_EXAMPLES, dropExampleFacts, getUserWords } from './examples';

const LIBRARIAN =
  'The user works as an Assistant Librarian at the University of Chittagong library.';
const PHYSICS = 'The user teaches physics at Khulna Zilla School.';
const KHULNA =
  "I just moved to Khulna and I now teach physics at Khulna Zilla School. What is Newton's first law, in one line?";

describe('dropExampleFacts', () => {
  const facts = MEMORY_EXAMPLES.flatMap((example) =>
    example.facts.map((fact) => ({ ...fact, message: example.message })),
  );

  it.each(facts)('refuses "$value" when the user never said it', ({ value }) => {
    expect(dropExampleFacts(value, 'What is 17 times 23?')).toBe('');
  });

  it.each(facts)('keeps "$value" when the user said it', ({ value, message }) => {
    expect(dropExampleFacts(value, message)).toBe(value);
  });

  it('returns other values exactly as given', () => {
    const value = `The user lives in Khulna.\n${PHYSICS} `;
    expect(dropExampleFacts(value, KHULNA)).toBe(value);
  });

  it.each([
    ['the exact example', `${LIBRARIAN} ${PHYSICS}`],
    [
      'the reworded example Gemma saved',
      `The user is an Assistant Librarian at the University of Chittagong library.\n${PHYSICS}`,
    ],
    ['an example at the end', `${PHYSICS} The user is a librarian.`],
    [
      'an example joined with "and"',
      'The user is an Assistant Librarian at the University of Chittagong and teaches physics at Khulna Zilla School.',
    ],
    [
      'an example in Bangla',
      `ব্যবহারকারী চট্টগ্রাম বিশ্ববিদ্যালয়ের সহকারী লাইব্রেরিয়ান। ${PHYSICS}`,
    ],
  ])('keeps only the real fact beside %s', (_name, value) => {
    expect(dropExampleFacts(value, KHULNA)).toBe(PHYSICS);
  });

  it('keeps the real half of the name and city example', () => {
    expect(
      dropExampleFacts("The user's name is Tanvir and the user lives in Khulna.", KHULNA),
    ).toBe('The user lives in Khulna.');
  });

  it('keeps the university, not the job, when the user names only the university', () => {
    const joined = 'আমি এখন চট্টগ্রাম বিশ্ববিদ্যালয়ে যোগ দিয়েছি।';
    expect(dropExampleFacts(LIBRARIAN, joined)).toBe(
      'The user is at the University of Chittagong.',
    );
    const saved = 'The user is a Lecturer at the University of Chittagong.';
    expect(dropExampleFacts(LIBRARIAN, 'Hello', saved)).toBe('');
    expect(dropExampleFacts(LIBRARIAN, joined, saved)).toBe('');
  });

  it.each([
    ['The user is a Librarian at BUET.', 'ami BUET er librarian, chutir niyom ki?'],
    ['The user is a Librarian at BUET.', 'আমি বুয়েটের গ্রন্থাগারিক, ছুটির নিয়ম কী?'],
    ['The user studies at the University of Chittagong.', 'ami CU te porchi, thesis topic dao'],
    ['The user studies at the University of Chittagong.', 'আমি চবিতে পড়ি'],
    ["The user's name is Tanvir.", 'আমি তানভীর'],
    ['The user lives in Rangpur.', 'ami rongpur e thaki'],
    ['The user prefers short answers.', 'এখন থেকে সব উত্তর ছোট করে দিও।'],
    ['The user prefers short answers.', 'সবসময় সংক্ষেপে লিখবে'],
    ['The user prefers short answers.', 'Going forward, keep every answer under five sentences.'],
    ['The user prefers brief replies.', 'ekhon theke choto kore bolba'],
  ])('keeps "%s" for "%s"', (value, message) => {
    expect(dropExampleFacts(value, message)).toBe(value);
  });

  it('does not take unrelated words for a wish for short answers', () => {
    const value = 'The user prefers short answers.';
    expect(dropExampleFacts(value, 'আমার কম্পিউটার চালু হচ্ছে না')).toBe('');
    expect(dropExampleFacts(value, 'How do I reset my password online?')).toBe('');
  });
});

describe('getUserWords', () => {
  it('leaves out what the assistant wrote', () => {
    const words = getUserWords(
      '# Current Chat:\n\nHuman: Where can I read?\nAI: Try a library.\nAsk the librarian.\nHuman: Thanks.\nBye.',
    );
    expect(words).not.toMatch(/librar/i);
    expect(words).toContain('Where can I read?');
    expect(words).toContain('Bye.');
  });

  it('keeps a message whose label was cut off', () => {
    expect(getUserWords('# Current Chat:\n\nI am a librarian.\nAI: Hello.')).toContain('librarian');
  });
});
