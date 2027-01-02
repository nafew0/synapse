import type { SpeechLanguage, SpeechReader, Word } from './engine';
import { isCommonEnglish, isMostlyLatin } from './language';
import { SAMPLE_RATE } from './engine';

/** Shortest stretch of new audio worth reading the phrase again for. */
const REFRESH_SECONDS = 0.5;
/** New audio to wait for, as a multiple of how long the last read took: keeps a slow device from
 *  falling behind by updating the words less often. */
const REFRESH_COST = 2;
/** Silence after the last word that ends a phrase. */
const PAUSE_SECONDS = 0.8;
/** Silence kept after the last word of a finished phrase, so its tail is not cut off. */
const TAIL_SECONDS = 0.3;
/** A phrase spoken without a pause is split once it is this long. */
const MAX_PHRASE_SECONDS = 15;
/** The newest words stay open when a long phrase is split: what follows can still change them. */
const OPEN_SECONDS = 3;
/** Audio with no words in it is dropped, apart from this much, where a word may be starting. */
const LEAD_SECONDS = 1;
/** A phrase's language is settled once this much of it has been heard. */
const SETTLED_SECONDS = 5;
/** Up to this many words the Bangla model may spell English in Bangla letters ("থ্যাংক ইউ"). */
const SHORT_WORDS = 6;
/** How far the detector must lean to English before a short phrase is tried as English. */
const MIN_LEANING = 1.5;

export function joinWords(words: Word[]): string {
  return words.reduce((text, word) => text + (text && !word.join ? ' ' : '') + word.text, '');
}

/** Index of the word a long phrase is split before: the one after its longest gap. */
export function splitIndex(words: Word[], seconds: number): number {
  let index = 0;
  let longest = -1;
  for (let i = 1; i < words.length && words[i].start <= seconds - OPEN_SECONDS; i++) {
    const gap = words[i].start - words[i - 1].end;
    if (gap >= longest) {
      longest = gap;
      index = i;
    }
  }
  return index;
}

/**
 * Turns speech into text while it is spoken. The current phrase is read again as it grows, so its
 * words can still be corrected, and is kept as it stands once the speaker pauses.
 */
export class LiveTake {
  private readonly reader: SpeechReader;
  private readonly chosen?: SpeechLanguage;
  private readonly now: () => number;
  private audio = new Float32Array(SAMPLE_RATE * (MAX_PHRASE_SECONDS + 5));
  private length = 0;
  private readLength = 0;
  private settled = false;
  private cost = 0;
  private language: SpeechLanguage;
  private finished: string[] = [];
  private open = '';

  constructor(
    reader: SpeechReader,
    chosen?: SpeechLanguage,
    now: () => number = () => performance.now(),
  ) {
    this.reader = reader;
    this.chosen = chosen;
    this.now = now;
    this.language = chosen ?? 'bn';
  }

  /** The words so far. The models end every read with a full stop, so an open phrase's is left off. */
  get text(): string {
    return this.join(this.open.replace(/[।.…]+$/, ''));
  }

  push(chunk: Float32Array): void {
    if (this.length + chunk.length > this.audio.length) {
      const larger = new Float32Array((this.length + chunk.length) * 2);
      larger.set(this.audio.subarray(0, this.length));
      this.audio = larger;
    }
    this.audio.set(chunk, this.length);
    this.length += chunk.length;
  }

  /** Reads the phrase again if enough was said since the last time. Answers whether it did. */
  step(): boolean {
    const fresh = (this.length - this.readLength) / SAMPLE_RATE;
    if (fresh < Math.max(REFRESH_SECONDS, (this.cost * REFRESH_COST) / 1000)) {
      return false;
    }
    const started = this.now();
    const words = this.read(this.settled);
    this.settled = this.length >= SETTLED_SECONDS * SAMPLE_RATE;
    this.keep(words);
    this.cost = this.now() - started;
    return true;
  }

  finish(): string {
    if (this.length > this.readLength) {
      this.open = joinWords(this.read(false));
    }
    return this.join(this.open);
  }

  private join(open: string): string {
    return [...this.finished, open].filter(Boolean).join(' ');
  }

  private read(settled: boolean): Word[] {
    const phrase = this.audio.subarray(0, this.length);
    this.readLength = this.length;
    if (this.chosen || (settled && this.language === 'en')) {
      return this.reader.read(phrase, this.language);
    }
    const bangla = this.reader.read(phrase, 'bn');
    const english = this.readEnglish(phrase, bangla);
    this.language = english ? 'en' : 'bn';
    return english ?? bangla;
  }

  /** The phrase in English, or `null` when it was spoken in Bangla. */
  private readEnglish(phrase: Float32Array, bangla: Word[]): Word[] | null {
    if (isMostlyLatin(bangla)) {
      const words = this.reader.read(phrase, 'en');
      return words.length > 0 ? words : null;
    }
    const short = bangla.length > 0 && bangla.length <= SHORT_WORDS;
    if (!short || this.reader.leaning(phrase) < MIN_LEANING) {
      return null;
    }
    const words = this.reader.read(phrase, 'en');
    return isCommonEnglish(words) ? words : null;
  }

  private keep(heard: Word[]): void {
    const seconds = this.length / SAMPLE_RATE;
    const ends = heard.length > 0 && seconds - heard[heard.length - 1].end >= PAUSE_SECONDS;
    const long = seconds > MAX_PHRASE_SECONDS;
    /** A long English phrase may have gone on in Bangla: it is checked once more before it is kept. */
    const words = this.language === 'en' && (ends || long) ? this.read(false) : heard;
    const last = words.at(-1);
    if (!last) {
      this.open = '';
      this.drop(seconds - LEAD_SECONDS);
      return;
    }
    if (seconds - last.end >= PAUSE_SECONDS) {
      this.finished.push(joinWords(words));
      this.open = '';
      this.drop(last.end + TAIL_SECONDS);
      return;
    }
    const index = long ? splitIndex(words, seconds) : 0;
    if (index > 0) {
      this.finished.push(joinWords(words.slice(0, index)));
      this.drop((words[index - 1].end + words[index].start) / 2);
    }
    this.open = joinWords(words.slice(index));
  }

  private drop(seconds: number): void {
    const samples = Math.min(this.length, Math.max(0, Math.floor(seconds * SAMPLE_RATE)));
    this.audio.copyWithin(0, samples, this.length);
    this.length -= samples;
    this.readLength = Math.max(0, this.readLength - samples);
    if (samples > 0) {
      this.settled = false;
    }
  }
}
