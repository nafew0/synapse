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
  /** `null` when there is no speech to tell it from. */
  detect(audio: Float32Array): SpeechLanguage | null;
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
  tinylid_set_vad(detector: number, vad: number, bytes: number): number;
  tinylid_detect(
    detector: number,
    audio: number,
    samples: number,
    candidates: number,
    out: number,
    outBytes: number,
    probability: number,
  ): number;
}

type Region = [pointer: number, bytes: number];

export const SAMPLE_RATE = 16000;

/**
 * English is chosen only from this confidence up. The English model turns Bangla into nonsense
 * (about 95% of characters wrong) while the Bangla model still writes usable English (9%), so a
 * doubtful phrase is read as Bangla.
 */
export const MIN_ENGLISH_CONFIDENCE = 0.25;
const ERROR_BYTES = 512;

/** TinyASR's WebAssembly build. Runs in a worker: every call blocks until it is done. */
export class Engine implements SpeechReader {
  private readonly wasm: TinyAsrExports;
  private readonly vad: Region;
  private readonly detector: number;
  private readonly models = new Map<SpeechLanguage, number>();

  constructor(module: WebAssembly.Module, vad: Uint8Array, detector: Uint8Array) {
    const env = { now: () => performance.now() / 1000 };
    const instance = new WebAssembly.Instance(module, { env });
    this.wasm = instance.exports as typeof instance.exports & TinyAsrExports;
    this.vad = this.copy(vad);
    const bytes = this.copy(detector);
    this.detector = this.wasm.tinylid_load(...bytes);
    this.release(bytes);
    if (!this.detector || this.wasm.tinylid_set_vad(this.detector, ...this.vad) !== 0) {
      throw new Error('The language detector could not be loaded');
    }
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

  detect(audio: Float32Array): SpeechLanguage | null {
    const input = this.copyAudio(audio);
    const candidates = this.copyText('bn,en');
    const out = this.copy(new Uint8Array(32));
    const probability = this.copy(new Uint8Array(4));
    const found = this.wasm.tinylid_detect(
      this.detector,
      input[0],
      audio.length,
      candidates[0],
      ...out,
      probability[0],
    );
    const code = this.text(out[0]);
    const [confidence] = new Float32Array(this.wasm.memory.buffer, probability[0], 1);
    [input, candidates, out, probability].forEach((region) => this.release(region));
    if (found !== 1) {
      return null;
    }
    return code === 'en' && confidence >= MIN_ENGLISH_CONFIDENCE ? 'en' : 'bn';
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
