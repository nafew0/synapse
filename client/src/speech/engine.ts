export type SpeechLanguage = 'bn' | 'en';

/** One recognised word, in seconds from the start of the audio it was read from. */
export interface Word {
  text: string;
  start: number;
  end: number;
  /** Written against the word before it, without a space. */
  join?: boolean;
}

/** What live typing needs from a recogniser; {@link Engine} is the real one. */
export interface SpeechReader {
  read(audio: Float32Array, language: SpeechLanguage): Word[];
  /** How much likelier English is than Bangla, as a log ratio: above zero leans to English. */
  leaning(audio: Float32Array): number;
}

interface TinyAsrExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc(bytes: number): number;
  tinyasr_dealloc(pointer: number, bytes: number): void;
  tinyasr_load(
    model: number,
    modelBytes: number,
    vad: number,
    vadBytes: number,
    error: number,
    errorBytes: number,
  ): number;
  tinyasr_file_new(
    model: number,
    language: number,
    beam: number,
    error: number,
    errorBytes: number,
  ): number;
  tinyasr_file_push(file: number, audio: number, samples: number): void;
  tinyasr_file_next(file: number): number;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_free(file: number): void;
  tinylid_load(model: number, bytes: number): number;
  tinylid_num_languages(detector: number): number;
  tinylid_language(detector: number, index: number): number;
  tinylid_predict(
    detector: number,
    audio: number,
    samples: number,
    rate: number,
    exact: number,
    out: number,
  ): number;
}

type Region = [pointer: number, bytes: number];

export const SAMPLE_RATE = 16000;

const ERROR_BYTES = 512;
const MIN_ODDS = 1e-4;

/** TinyASR's WebAssembly build. Runs in a worker: every call blocks until it is done. */
export class Engine implements SpeechReader {
  private readonly wasm: TinyAsrExports;
  private readonly vad: Region;
  private readonly detector: number;
  private readonly languages: string[];
  private readonly models = new Map<SpeechLanguage, number>();

  constructor(module: WebAssembly.Module, vad: Uint8Array, detector: Uint8Array) {
    const env = { now: () => performance.now() / 1000 };
    const instance = new WebAssembly.Instance(module, { env });
    this.wasm = instance.exports as typeof instance.exports & TinyAsrExports;
    this.vad = this.copy(vad);
    const bytes = this.copy(detector);
    this.detector = this.wasm.tinylid_load(...bytes);
    this.release(bytes);
    if (!this.detector) {
      throw new Error('The language detector could not be loaded');
    }
    this.languages = Array.from(
      { length: this.wasm.tinylid_num_languages(this.detector) },
      (_, index) => this.text(this.wasm.tinylid_language(this.detector, index)),
    );
  }

  load(language: SpeechLanguage, model: Uint8Array): void {
    const bytes = this.copy(model);
    const error = this.copy(new Uint8Array(ERROR_BYTES));
    const loaded = this.wasm.tinyasr_load(...bytes, ...this.vad, ...error);
    const reason = this.text(error[0]);
    this.release(bytes);
    this.release(error);
    if (!loaded) {
      throw new Error(reason || `The ${language} speech model could not be loaded`);
    }
    this.models.set(language, loaded);
  }

  leaning(audio: Float32Array): number {
    const input = this.copyAudio(audio);
    const out = this.copy(new Uint8Array(this.languages.length * 4));
    this.wasm.tinylid_predict(this.detector, input[0], audio.length, SAMPLE_RATE, 0, out[0]);
    const odds = new Float32Array(this.wasm.memory.buffer, out[0], this.languages.length);
    const [english, bangla] = [this.languages.indexOf('en'), this.languages.indexOf('bn')];
    const leaning = Math.log((odds[english] + MIN_ODDS) / (odds[bangla] + MIN_ODDS));
    this.release(input);
    this.release(out);
    return leaning;
  }

  read(audio: Float32Array, language: SpeechLanguage): Word[] {
    const code = this.copyText(language);
    const error = this.copy(new Uint8Array(ERROR_BYTES));
    const file = this.wasm.tinyasr_file_new(this.models.get(language) ?? 0, code[0], 0, ...error);
    const reason = this.text(error[0]);
    this.release(code);
    this.release(error);
    if (!file) {
      throw new Error(reason || 'The recording could not be read');
    }
    const input = this.copyAudio(audio);
    this.wasm.tinyasr_file_push(file, input[0], audio.length);
    this.release(input);
    this.wasm.tinyasr_file_finish(file);
    const words: Word[] = [];
    for (let p = this.wasm.tinyasr_file_next(file); p; p = this.wasm.tinyasr_file_next(file)) {
      words.push(...(JSON.parse(this.text(p)) as Word[]));
    }
    this.wasm.tinyasr_file_free(file);
    return words;
  }

  private copy(bytes: Uint8Array): Region {
    const pointer = this.wasm.tinyasr_alloc(bytes.length);
    new Uint8Array(this.wasm.memory.buffer).set(bytes, pointer);
    return [pointer, bytes.length];
  }

  private copyText(value: string): Region {
    return this.copy(new TextEncoder().encode(`${value}\0`));
  }

  private copyAudio(audio: Float32Array): Region {
    return this.copy(new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength));
  }

  private text(pointer: number): string {
    const memory = new Uint8Array(this.wasm.memory.buffer);
    return new TextDecoder().decode(memory.slice(pointer, memory.indexOf(0, pointer)));
  }

  private release([pointer, bytes]: Region): void {
    this.wasm.tinyasr_dealloc(pointer, bytes);
  }
}
