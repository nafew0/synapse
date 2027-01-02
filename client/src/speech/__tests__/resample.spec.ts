import { Resampler } from '../resample';

const tone = (hertz: number, rate: number, seconds = 0.5) =>
  Float32Array.from({ length: rate * seconds }, (_, i) =>
    Math.sin((2 * Math.PI * hertz * i) / rate),
  );

function convert(input: Float32Array, rate: number, chunk: number): number[] {
  const resampler = new Resampler(rate);
  const output: number[] = [];
  for (let i = 0; i < input.length; i += chunk) {
    output.push(...resampler.push(input.subarray(i, i + chunk)));
  }
  return output;
}

const loudness = (samples: number[]) =>
  Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);

describe('Resampler', () => {
  it.each([48000, 44100, 32000, 8000])('keeps speech and its length from %i Hz', (rate) => {
    const output = convert(tone(1000, rate), rate, 2048);
    const expected = tone(1000, 16000);
    expect(Math.abs(output.length - 8000)).toBeLessThan(60);
    const worst = Math.max(
      ...output.slice(100, -100).map((sample, i) => Math.abs(sample - expected[i + 100])),
    );
    expect(worst).toBeLessThan(0.02);
  });

  it('removes what 16 kHz cannot hold instead of folding it into speech', () => {
    expect(loudness(convert(tone(11000, 48000), 48000, 2048).slice(100))).toBeLessThan(0.01);
  });

  it('gives the same audio however it is cut up', () => {
    const input = tone(440, 44100);
    const whole = convert(input, 44100, input.length);
    const pieces = convert(input, 44100, 127);
    expect(pieces).toHaveLength(whole.length);
    pieces.forEach((sample, i) => expect(sample).toBeCloseTo(whole[i], 4));
  });

  it('passes 16 kHz through', () => {
    const input = tone(440, 16000);
    expect(new Resampler(16000).push(input)).toBe(input);
  });
});
