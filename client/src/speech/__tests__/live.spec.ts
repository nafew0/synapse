import type { SpeechLanguage, SpeechReader, Word } from '../engine';
import { LiveTake, joinWords, splitIndex } from '../live';
import { SAMPLE_RATE } from '../engine';

const seconds = (length: number) => new Float32Array(Math.round(length * SAMPLE_RATE));

type Spoken = Word & { bangla?: string; english?: string };

/**
 * Speech given as words with their times, read from wherever the phrase begins. Like the real
 * models, the Bangla one may spell a word its own way, and so may the English one.
 */
class Speaker implements SpeechReader {
  reads: { length: number; language: SpeechLanguage }[] = [];
  lean = 0;
  words: Spoken[];

  constructor(words: Spoken[]) {
    this.words = words;
  }

  read(audio: Float32Array, language: SpeechLanguage): Word[] {
    const length = audio.length / SAMPLE_RATE;
    this.reads.push({ length, language });
    return this.words
      .map(({ bangla, english, ...word }) => ({
        text: (language === 'bn' ? bangla : english) ?? word.text,
        start: word.start - audio[0],
        end: word.end - audio[0],
      }))
      .filter((word) => word.start >= 0 && word.end <= length);
  }

  leaning(): number {
    return this.lean;
  }
}

/** Audio whose samples say when they were heard, so the speaker knows where a phrase begins. */
const timed = (from: number, to: number) =>
  seconds(to - from).map((_, i) => from + i / SAMPLE_RATE);

const word = (text: string, start: number, end: number): Word => ({ text, start, end });

function speak(take: LiveTake, until: number, from = 0) {
  const shown: string[] = [];
  for (let t = from; t < until; t += 0.25) {
    take.push(timed(t, t + 0.25));
    if (take.step()) {
      shown.push(take.text);
    }
  }
  return shown;
}

describe('LiveTake', () => {
  it('shows words while they are spoken and keeps them after a pause', () => {
    const speaker = new Speaker([word('আমি', 0.1, 0.5), word('ভালো', 0.6, 1), word('আছি', 3, 3.4)]);
    const take = new LiveTake(speaker, undefined, () => 0);
    const shown = speak(take, 4);

    expect(shown[0]).toBe('আমি');
    expect(shown).toContain('আমি ভালো');
    expect(take.finish()).toBe('আমি ভালো আছি');
    expect(speaker.reads[speaker.reads.length - 1].length).toBeLessThan(3);
  });

  it('splits a phrase that goes on without a pause, without losing or repeating a word', () => {
    const words = Array.from({ length: 40 }, (_, i) => word(`w${i}`, i + 0.1, i + 0.9));
    const speaker = new Speaker(words);
    const take = new LiveTake(speaker, 'en', () => 0);
    speak(take, 40);

    expect(take.finish()).toBe(words.map(({ text }) => text).join(' '));
    expect(Math.max(...speaker.reads.map(({ length }) => length))).toBeLessThan(17);
  });

  it('leaves the full stop off a phrase that is still being spoken', () => {
    const take = new LiveTake(new Speaker([word('ভালো।', 0.1, 0.5)]), undefined, () => 0);
    take.push(timed(0, 0.6));
    take.step();
    expect(take.text).toBe('ভালো');
    expect(take.finish()).toBe('ভালো।');
  });

  it('reads less often when reading is slow', () => {
    const words = Array.from({ length: 12 }, (_, i) => word(`w${i}`, i + 0.1, i + 0.9));
    const fast = new Speaker(words);
    const slow = new Speaker(words);
    let clock = 0;
    speak(new LiveTake(fast, 'en', () => 0), 12);
    speak(new LiveTake(slow, 'en', () => (clock += 1000)), 12);

    expect(fast.reads.length).toBeGreaterThan(20);
    expect(slow.reads.length).toBeLessThan(8);
  });

  it('writes English as the English model hears it, phrase by phrase', () => {
    const speaker = new Speaker([
      { ...word('fans', 0.1, 0.9), bangla: 'fencer', english: 'fans' },
      { ...word('ভালো', 4, 4.8), english: 'Yellow' },
      { ...word('roof', 8, 8.8), bangla: 'ruf', english: 'roof' },
    ]);
    const take = new LiveTake(speaker, undefined, () => 0);
    speak(take, 11);
    expect(take.finish()).toBe('fans ভালো roof');
  });

  it('keeps a Bangla phrase with English words in it in Bangla', () => {
    const speaker = new Speaker([
      { ...word('আমার', 0.1, 0.5), english: 'Ammar' },
      word('laptop', 0.6, 1.1),
      { ...word('নষ্ট', 1.2, 1.6), english: 'nose to' },
    ]);
    const take = new LiveTake(speaker, undefined, () => 0);
    speak(take, 2);
    expect(take.finish()).toBe('আমার laptop নষ্ট');
  });

  it.each([
    ['How are you', 'হাওরে ইউ', 2, 'How are you'],
    ['How are you', 'হাওরে ইউ', 0, 'হাওরে ইউ'],
    ['Came on the chin', 'কেমন আছেন', 2, 'কেমন আছেন'],
  ])(
    'tries a short phrase as English only when it sounds and reads like it: "%s" or "%s"',
    (english, bangla, lean, expected) => {
      const speaker = new Speaker([{ ...word('', 0.1, 0.9), bangla, english }]);
      speaker.lean = lean;
      const take = new LiveTake(speaker, undefined, () => 0);
      speak(take, 1.5);
      expect(take.finish()).toBe(expected);
    },
  );

  it('notices when a long English phrase goes on in Bangla without a pause', () => {
    const english = Array.from({ length: 5 }, (_, i) => word(`w${i}`, i + 0.1, i + 0.9));
    const bangla = Array.from({ length: 8 }, (_, i) => ({
      ...word('বাংলা', i + 5.1, i + 5.9),
      english: 'bang',
    }));
    const take = new LiveTake(new Speaker([...english, ...bangla]), undefined, () => 0);
    speak(take, 15);
    expect(take.finish()).not.toContain('bang');
  });

  it('reads only with the chosen language', () => {
    const speaker = new Speaker([word('hello', 0.1, 1.8)]);
    const leaning = jest.spyOn(speaker, 'leaning');
    speak(new LiveTake(speaker, 'en', () => 0), 4);
    expect(leaning).not.toHaveBeenCalled();
    expect(new Set(speaker.reads.map(({ language }) => language))).toEqual(new Set(['en']));
  });

  it('holds on to little audio while nobody speaks', () => {
    const speaker = new Speaker([]);
    const take = new LiveTake(speaker, undefined, () => 0);
    speak(take, 30);
    expect(take.finish()).toBe('');
    expect(Math.max(...speaker.reads.map(({ length }) => length))).toBeLessThan(2);
  });
});

describe('words', () => {
  it('joins words with spaces except where they are written together', () => {
    expect(joinWords([word('a', 0, 1), { ...word('b', 1, 2), join: true }, word('c', 2, 3)])).toBe(
      'ab c',
    );
  });

  it('splits at the longest gap, leaving the newest words open', () => {
    const words = [word('a', 0, 1), word('b', 1.1, 2), word('c', 2.6, 3), word('d', 14, 15)];
    expect(splitIndex(words, 16)).toBe(2);
    expect(splitIndex([word('a', 0, 15)], 16)).toBe(0);
  });
});
