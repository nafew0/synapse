/** Batches the microphone's 128-sample blocks, and hands over the rest when asked to. */
const PROCESSOR = `
registerProcessor('speech-capture', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(2048);
    this.length = 0;
    this.port.onmessage = () => {
      this.flush();
      this.port.postMessage(null);
    };
  }
  flush() {
    if (this.length > 0) {
      const part = this.block.slice(0, this.length);
      this.port.postMessage(part, [part.buffer]);
      this.length = 0;
    }
  }
  process([[samples]]) {
    if (samples) {
      if (this.length + samples.length > this.block.length) this.flush();
      this.block.set(samples, this.length);
      this.length += samples.length;
    }
    return true;
  }
});`;

const FLUSH_TIMEOUT_MS = 250;

export interface Capture {
  rate: number;
  analyser: AnalyserNode;
  /** Hands over the last of the audio, then lets the microphone go. */
  stop: () => Promise<void>;
  /** Lets the microphone go at once. */
  close: () => void;
}

/** Opens the microphone and passes on its audio until stopped. */
export async function openCapture(
  onAudio: (chunk: Float32Array) => void,
  onEnded: () => void,
): Promise<Capture> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  const context = new AudioContext();
  const close = () => {
    stream.getTracks().forEach((track) => track.stop());
    if (context.state !== 'closed') {
      void context.close().catch(() => undefined);
    }
  };

  try {
    const url = URL.createObjectURL(new Blob([PROCESSOR], { type: 'text/javascript' }));
    await context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    const node = new AudioWorkletNode(context, 'speech-capture', {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    let flushed = () => {};
    node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) =>
      data ? onAudio(data) : flushed();
    source.connect(analyser);
    source.connect(node);
    stream.getAudioTracks()[0]?.addEventListener('ended', onEnded);
    await context.resume();

    const stop = async () => {
      await new Promise<void>((resolve) => {
        flushed = resolve;
        setTimeout(resolve, FLUSH_TIMEOUT_MS);
        node.port.postMessage('flush');
      });
      close();
    };
    return { rate: context.sampleRate, analyser, stop, close };
  } catch (error) {
    close();
    throw error;
  }
}
