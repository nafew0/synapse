/**
 * A person, place or preference that belongs to a worked example. A saved fact that names it is
 * a copy of the example unless the user said it too, in English, Bangla or Banglish.
 */
interface ExampleMark {
  /** Finds it in a fact the model wants to save */
  value: RegExp;
  /** Finds it in what the user wrote. Keep it broad: a miss here loses a real fact */
  said: RegExp;
  /** What is still true when the user said this but the rest of the sentence is a copy */
  fact?: string;
}

interface MemoryExample {
  message: string;
  facts: ReadonlyArray<{ key: string; value: string; marks: readonly ExampleMark[] }>;
}

/**
 * Worked examples shown to the memory model as earlier chat turns, with real
 * `set_memory` calls. With them Gemma 4 caught every Bangla, Banglish and English
 * self-introduction in `docs/llmtest.py` (prompt v9: 190/190, held-out 55/55);
 * without them it missed "আমি … + question" messages. Keep them in step with
 * `FEW_SHOT` there, and keep their people and places out of the test cases.
 *
 * The model sometimes saves an example as a fact about the user (13% of runs of
 * `example_leak_en` there, 30% of `update_bn`), often reworded, so each fact lists the marks that give it away.
 */
export const MEMORY_EXAMPLES: readonly MemoryExample[] = [
  {
    message:
      'আমি চট্টগ্রাম বিশ্ববিদ্যালয়ের লাইব্রেরিতে সহকারী লাইব্রেরিয়ান হিসেবে কাজ করি। নতুন বই কেনার প্রস্তাব কীভাবে লিখব?',
    facts: [
      {
        key: 'work_info',
        value: 'The user works as an Assistant Librarian at the University of Chittagong library.',
        marks: [
          {
            value: /librar|লাইব্রের|গ্রন্থাগার/i,
            said: /librar|libr[ae]r|laibr|lib\b|লাইব্র|গ্রন্থাগার|পাঠাগার|granthagar|pathagar/i,
          },
          {
            value:
              /university of (?:chittagong|chattogram)|(?:chittagong|chattogram) university|চট্টগ্রাম বিশ্ব/i,
            said: /ch[iao]tt?[ao]?g|ctg|\bcu(?:et)?\b|চট্ট|চিটাগ|চবি|চুয়েট/i,
            fact: 'The user is at the University of Chittagong.',
          },
        ],
      },
    ],
  },
  { message: 'Write a 3-line birthday message for my sister.', facts: [] },
  {
    message: 'ami Tanvir, Rangpur e thaki. Amake always choto kore uttor dio. Ajker weather kemon?',
    facts: [
      {
        key: 'personal_info',
        value: "The user's name is Tanvir and the user lives in Rangpur.",
        marks: [
          { value: /tanvir|তানভ/i, said: /tan[vb]|তান[ভব]/i },
          {
            value: /rangpur|রংপুর|রঙপুর/i,
            said: /r[aou]ng?pur|রংপুর|রঙপুর|rokeya|রোকেয়া|\bbrur\b|বেরোবি|\brp?mc\b|রমেক/i,
          },
        ],
      },
      {
        key: 'preferences',
        value: 'The user prefers short answers.',
        marks: [
          {
            value: /\b(?:short|brief|concise)\b[^.]*\b(?:answer|repl|response)/i,
            said: /short|brief|concise|crisp|succinct|to the point|summar|(?:just|only) (?:the )?answer|\b(?:long|lengthy?|words?|sentences?|lines?|paragraphs?)\b|\b[cs]h?h?oto\b|so[nm]g?kh?ep|\blomba\b|\b(?:boro|kom) (?:kore|uttor|kotha)|ছোট|সংক্ষ|লম্বা|দীর্ঘ|(?:বড.{0,3}|কম) (?:করে|উত্তর|কথা)|শব্দ|বাক্য|লাইন|অল্প/i,
          },
        ],
      },
    ],
  },
];

const MARKS = MEMORY_EXAMPLES.flatMap(({ facts }) => facts.flatMap(({ marks }) => marks));

/** A clause that still reads as a fact once "The user" is put in front of it. */
const CLAUSE_VERB =
  /^(?:is|was|has|works|worked|teaches|studies|lives|joined|runs|uses|prefers|likes|wants)\b/i;

/**
 * The user's own words in the memory input, which is one buffer of `Human:` and `AI:` turns.
 * Text before the first label is kept: a long message loses its label when the input is cut.
 */
export function getUserWords(input: string): string {
  return input
    .split(/^(?=(?:Human|AI): )/m)
    .filter((turn) => !turn.startsWith('AI: '))
    .join('\n');
}

export const splitSentences = (text: string): string[] => text.split(/(?<=[.!?\u0964])\s+|\n+/);

/** Keeps the true half of a sentence that joins an example to a real fact with "and". */
function keepClauses(sentence: string, copied: (text: string) => boolean): string {
  const kept: string[] = [];
  for (const clause of sentence.split(/\s*;\s*|,?\s+and\s+/i)) {
    if (copied(clause)) {
      continue;
    }
    if (/^the user\b/i.test(clause)) {
      kept.push(clause.replace(/^the/, 'The'));
    } else if (CLAUSE_VERB.test(clause)) {
      kept.push(`The user ${clause}`);
    }
  }
  return kept.map((clause) => (/[.!?\u0964]$/.test(clause) ? clause : `${clause}.`)).join(' ');
}

/**
 * Removes what the model copied from a worked example out of a value it wants to save.
 * Sentences are judged one by one, so real facts in the same value survive.
 * @param value - The value the model passed to `set_memory`
 * @param words - The user's own words: what they name is not a copy
 * @param saved - The user's saved memories: what they name is not a copy either
 * @returns the value, unchanged when nothing was copied, or `''` when nothing else is left
 */
export function dropExampleFacts(value: string, words: string, saved = ''): string {
  const known = `${words}\n${saved}`;
  const suspects = MARKS.filter((mark) => mark.value.test(value) && !mark.said.test(known));
  if (suspects.length === 0) {
    return value;
  }
  const copied = (text: string) => suspects.some((mark) => mark.value.test(text));
  const saidPart = (sentence: string) =>
    MARKS.find(
      (mark) =>
        mark.fact != null &&
        mark.value.test(sentence) &&
        mark.said.test(words) &&
        !mark.value.test(saved),
    )?.fact;
  return splitSentences(value)
    .map((sentence) =>
      copied(sentence) ? keepClauses(sentence, copied) || saidPart(sentence) : sentence.trim(),
    )
    .filter(Boolean)
    .join(' ');
}
