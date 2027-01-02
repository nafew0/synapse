import type { SpeechLanguage } from './engine';

export type ToWorker =
  | { type: 'load'; base: string }
  | { type: 'start'; id: number; rate: number; language?: SpeechLanguage }
  | { type: 'audio'; id: number; chunk: Float32Array }
  | { type: 'finish'; id: number }
  | { type: 'drop' };

export type FromWorker =
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'ready' }
  | { type: 'text'; id: number; text: string }
  | { type: 'finished'; id: number; text: string }
  | { type: 'failed'; message: string };
