/** On its own so tests can stand in for the worker: jest cannot load one from a module URL. */
export const spawnWorker = (): Worker =>
  new Worker(new URL('./live.worker.ts', import.meta.url), { type: 'module' });
