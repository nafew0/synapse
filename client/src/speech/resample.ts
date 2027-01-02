import { SAMPLE_RATE } from './engine';

/** Sinc lobes on each side of a sample: enough to keep folded-back noise out of speech. */
const LOBES = 12;
/** Passes speech up to 7.2 kHz and has faded out by the 8 kHz limit of the new rate. */
const PASSBAND = 0.9;

/** Converts a microphone's audio to 16 kHz, chunk by chunk, with no seams between chunks. */
export class Resampler {
  private readonly step: number;
  private readonly cutoff: number;
  private readonly reach: number;
  private input = new Float32Array(0);
  /** Where the next output sample falls in `input`. */
  private position = 0;

  constructor(rate: number) {
    this.step = rate / SAMPLE_RATE;
    this.cutoff = Math.min(1, 1 / this.step) * PASSBAND;
    this.reach = Math.ceil(LOBES / this.cutoff);
    this.input = new Float32Array(this.reach);
    this.position = this.reach;
  }

  push(chunk: Float32Array): Float32Array {
    if (this.step === 1) {
      return chunk;
    }
    const input = new Float32Array(this.input.length + chunk.length);
    input.set(this.input);
    input.set(chunk, this.input.length);

    const last = input.length - this.reach - 1;
    const count = Math.max(0, Math.floor((last - this.position) / this.step) + 1);
    const output = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      output[i] = this.sample(input, this.position + i * this.step);
    }
    this.position += count * this.step;

    const used = Math.max(0, Math.floor(this.position) - this.reach);
    this.input = input.slice(used);
    this.position -= used;
    return output;
  }

  private sample(input: Float32Array, at: number): number {
    const from = Math.max(0, Math.ceil(at - this.reach));
    const to = Math.min(input.length - 1, Math.floor(at + this.reach));
    let sum = 0;
    for (let i = from; i <= to; i++) {
      const x = Math.PI * (i - at);
      const sinc = x === 0 ? this.cutoff : Math.sin(x * this.cutoff) / x;
      sum += input[i] * sinc * (0.5 + 0.5 * Math.cos(x / this.reach));
    }
    return sum;
  }
}
