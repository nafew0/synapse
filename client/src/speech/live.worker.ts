import type { FromWorker, ToWorker } from './messages';
import { Resampler } from './resample';
import { getModels } from './models';
import { Engine } from './engine';
import { LiveTake } from './live';

interface Take {
  id: number;
  resampler: Resampler;
  /** Audio heard before the models were loaded. */
  waiting: Float32Array[];
  live?: LiveTake;
  language?: 'bn' | 'en';
  finishing: boolean;
  shown: string;
}

const send = (message: FromWorker) => postMessage(message);
const fail = (error: unknown) =>
  send({ type: 'failed', message: error instanceof Error ? error.message : String(error) });

let engine: Engine | null = null;
let take: Take | null = null;
let scheduled = false;

async function load(base: string): Promise<void> {
  const models = await getModels(base, (loaded, total) =>
    send({ type: 'progress', loaded, total }),
  );
  const loading = new Engine(models.module, models.vad, models.detector);
  loading.load('bn', models.bn);
  loading.load('en', models.en);
  engine = loading;
  send({ type: 'ready' });
  schedule();
}

/** Reading is put off until every waiting message is in, so a slow device reads the newest audio once. */
function schedule(): void {
  if (scheduled || !engine || !take) {
    return;
  }
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    try {
      work();
    } catch (error) {
      fail(error);
    }
  }, 0);
}

function work(): void {
  if (!engine || !take) {
    return;
  }
  const current = take;
  const live = (current.live ??= new LiveTake(engine, current.language));
  current.waiting.forEach((chunk) => live.push(chunk));
  current.waiting = [];

  if (current.finishing) {
    take = null;
    send({ type: 'finished', id: current.id, text: live.finish() });
    return;
  }
  if (!live.step()) {
    return;
  }
  if (live.text !== current.shown) {
    current.shown = live.text;
    send({ type: 'text', id: current.id, text: live.text });
  }
  schedule();
}

addEventListener('message', ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'load') {
    load(data.base).catch(fail);
    return;
  }
  if (data.type === 'start') {
    take = {
      id: data.id,
      resampler: new Resampler(data.rate),
      language: data.language,
      waiting: [],
      finishing: false,
      shown: '',
    };
    return;
  }
  if (data.type === 'drop') {
    take = null;
    return;
  }
  if (take?.id !== data.id) {
    return;
  }
  if (data.type === 'audio') {
    take.waiting.push(take.resampler.push(data.chunk));
  } else {
    take.finishing = true;
  }
  schedule();
});
