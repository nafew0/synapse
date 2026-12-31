import { summarizeThought, latestThought } from '../Reasoning';

describe('summarizeThought', () => {
  it('uses the first line without markdown', () => {
    expect(summarizeThought('**Planning the conversion**\n\nThe PDF has two tables.')).toBe(
      'Planning the conversion',
    );
  });

  it('skips leading blank lines and collapses spaces', () => {
    expect(summarizeThought('\n\n  ## Checking   the   template  \nmore')).toBe(
      'Checking the template',
    );
  });

  it('returns nothing for an empty thought', () => {
    expect(summarizeThought('   \n ')).toBe('');
  });
});

describe('latestThought', () => {
  it('shows the newest finished sentence, not the one still being written', () => {
    expect(
      latestThought('**Planning**\n\nI need the leave rules first. Then I will draft the ord'),
    ).toBe('I need the leave rules first.');
  });

  it('moves on as each sentence finishes', () => {
    expect(latestThought('I need the leave rules first. Then I will draft the order. ')).toBe(
      'Then I will draft the order.',
    );
  });

  it('reads Bangla sentences ending in a dari', () => {
    expect(latestThought('প্রথমে নিয়মগুলো দেখি। তারপর আদেশ লিখব। এখন')).toBe('তারপর আদেশ লিখব।');
  });

  it('is empty until a sentence ends', () => {
    expect(latestThought('I need to look at the')).toBe('');
  });

  it.each([
    ['a path', 'The build script sits under /mnt/data/skills, which is not reachable.'],
    ['a relative path', 'The rules are in ./references/leave.'],
    ['a tool id', 'I will need read_file to open them.'],
    ['a tool id in bold', 'I will need **create_file** here.'],
    ['inline code', 'I will call `letter` next.'],
    ['a source file', 'The layout comes from letter.json.'],
    ['the sandbox', 'The sandbox seems to be failing, so I am considering a different route.'],
    ['a skill', 'The template has to come from the formats skill.'],
    ['a tool', "I also don't have the search tool."],
    ['the system prompt', 'The system prompt asks for a short reply.'],
    ['a command', 'I will try one trivial command to see if it has recovered.'],
    ['running code', 'I cannot run code right now.'],
    ['the sandbox in Bangla', 'স্যান্ডবক্স কাজ করছে না।'],
  ])('passes over a sentence naming %s for the newest one without any', (_name, internal) => {
    expect(latestThought(`I am drafting the leave order. ${internal} Next`)).toBe(
      'I am drafting the leave order.',
    );
    expect(latestThought(internal)).toBe('');
  });

  it('shows the next clean sentence after an internal one that ends in a path', () => {
    expect(latestThought('The files are in /mnt/data. The leave is for three days.')).toBe(
      'The leave is for three days.',
    );
  });

  it.each([
    'The leave runs from 01/01/2027 to 03/01/2027.',
    'I will keep the name and/or designation as a placeholder.',
    'The Word file leave-order.docx needs a subject line.',
    'The source is https://example.com/notice and it looks current.',
    'The description covers the postal code and the memo number.',
  ])('keeps an ordinary sentence: %s', (sentence) => {
    expect(latestThought(sentence)).toBe(sentence);
  });
});
