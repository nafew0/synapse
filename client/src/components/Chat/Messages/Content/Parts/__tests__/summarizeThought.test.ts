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
});
