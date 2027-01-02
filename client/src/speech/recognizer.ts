import type { FromWorker, ToWorker } from './messages';
import type { SpeechLanguage } from './engine';
import type { Progress } from './models';
import { hasModels, modelsUrl } from './models';
import { spawnWorker } from './spawn';

/** The models take about 250 MB of memory, so they are let go once dictation has been idle this long. */
const IDLE_MS = 5 * 60 * 1000;

interface Take {
  id: number;
  onText: (text: string) => void;
  onError: (error: Error) => void;
  finish?: (text: string) => void;
}

/** Whether this browser can run the models and hear the microphone at all. */
export const isSupported = (): boolean =>
  typeof Worker !== 'undefined' &&
  typeof WebAssembly !== 'undefined' &&
  typeof AudioWorkletNode !== 'undefined' &&
  typeof DecompressionStream !== 'undefined' &&
  typeof caches !== 'undefined' &&
  navigator.mediaDevices?.getUserMedia != null;

/**
 * Speech recognition on this device, in a worker. Audio goes to the worker and text comes back:
 * nothing here sends either anywhere else.
 */
class Recognizer {
  private worker: Worker | null = null;
  private loading: Promise<void> | null = null;
  private settleLoading: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private take: Take | null = null;
  private ready = false;
  private lastId = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private onProgress: Progress | null = null;

  /** Whether a take can start right away, without downloading anything first. */
  async isReady(): Promise<boolean> {
    return this.ready || hasModels(modelsUrl());
  }

  load(onProgress?: Progress): Promise<void> {
    this.onProgress = onProgress ?? this.onProgress;
    if (this.loading) {
      return this.loading;
    }
    this.loading = new Promise((resolve, reject) => {
      this.settleLoading = { resolve, reject };
    });
    /** Callers that only start a take hear of a failure through its `onError`. */
    this.loading.catch(() => undefined);
    const worker = spawnWorker();
    this.worker = worker;
    worker.addEventListener('message', ({ data }: MessageEvent<FromWorker>) => this.receive(data));
    worker.addEventListener('error', (event) =>
      this.fail(new Error(event.message || 'The speech worker stopped')),
    );
    this.post({ type: 'load', base: modelsUrl() });
    this.rest();
    return this.loading;
  }

  start(
    rate: number,
    language: SpeechLanguage | undefined,
    handlers: Pick<Take, 'onText' | 'onError'>,
  ): void {
    void this.load();
    clearTimeout(this.idle);
    this.take = { id: ++this.lastId, ...handlers };
    this.post({ type: 'start', id: this.take.id, rate, language });
  }

  push(chunk: Float32Array): void {
    if (this.take) {
      this.post({ type: 'audio', id: this.take.id, chunk }, [chunk.buffer]);
    }
  }

  /** The take's whole text. Never settles for a take that fails: that goes to its `onError`. */
  finish(): Promise<string> {
    return new Promise((resolve) => {
      if (!this.take) {
        return;
      }
      this.take.finish = resolve;
      this.post({ type: 'finish', id: this.take.id });
    });
  }

  drop(): void {
    this.take = null;
    this.worker?.postMessage({ type: 'drop' } satisfies ToWorker);
    this.rest();
  }

  private post(message: ToWorker, transfer: Transferable[] = []): void {
    this.worker?.postMessage(message, transfer);
  }

  private receive(message: FromWorker): void {
    if (message.type === 'progress') {
      this.onProgress?.(message.loaded, message.total);
      return;
    }
    if (message.type === 'ready') {
      this.ready = true;
      this.settleLoading?.resolve();
      return;
    }
    if (message.type === 'failed') {
      this.fail(new Error(message.message));
      return;
    }
    const take = this.take;
    if (take?.id !== message.id) {
      return;
    }
    if (message.type === 'text') {
      take.onText(message.text);
      return;
    }
    this.take = null;
    this.rest();
    take.finish?.(message.text);
  }

  /** A recogniser that failed may be damaged, so the next take gets a new one. */
  private fail(error: Error): void {
    const take = this.take;
    this.settleLoading?.reject(error);
    this.close();
    take?.onError(error);
  }

  private rest(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      void this.loading?.then(() => {
        if (!this.take) {
          this.close();
        }
      });
    }, IDLE_MS);
  }

  private close(): void {
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.loading = null;
    this.settleLoading = null;
    this.onProgress = null;
    this.take = null;
  }
}

export const recognizer = new Recognizer();
