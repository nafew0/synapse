import type { Tick } from '../scope/xml';

/** One thing in a sequence; things with equal keys are the same thing. */
export interface AlignItem {
  key: string;
  text: string;
  /** Only things of one kind can be the same thing with other text. */
  kind: string;
}

/** Positions in the old and the new sequence; one of them is absent for a removed or added item. */
export interface AlignStep {
  old?: number;
  now?: number;
}

export interface Alignment {
  steps: AlignStep[];
  /** A stretch was too long to match item by item. */
  truncated: boolean;
}

type Pair = [old: number, now: number];

/** Cells of the largest table built for a longest common subsequence. */
const MAX_TABLE = 4_000_000;
const MAX_SIMILARITY = 2_500;
const MIN_SIMILARITY = 0.4;

interface Stretch {
  oldFrom: number;
  oldTo: number;
  nowFrom: number;
  nowTo: number;
}

/** The longest common subsequence of a stretch; of several, the one that matches earliest. */
function commonPairs(
  old: AlignItem[],
  now: AlignItem[],
  { oldFrom, oldTo, nowFrom, nowTo }: Stretch,
  tick: Tick,
): Pair[] {
  const width = nowTo - nowFrom + 1;
  const height = oldTo - oldFrom;
  const lengths = new Uint16Array((height + 1) * width);
  for (let row = height - 1; row >= 0; row--) {
    tick();
    const { key } = old[oldFrom + row];
    for (let column = width - 2; column >= 0; column--) {
      const at = row * width + column;
      lengths[at] =
        key === now[nowFrom + column].key
          ? lengths[at + width + 1] + 1
          : Math.max(lengths[at + width], lengths[at + 1]);
    }
  }
  const pairs: Pair[] = [];
  let row = 0;
  let column = 0;
  while (row < height && column < width - 1) {
    const at = row * width + column;
    if (old[oldFrom + row].key === now[nowFrom + column].key) {
      pairs.push([oldFrom + row++, nowFrom + column++]);
    } else if (lengths[at + width] >= lengths[at + 1]) {
      row++;
    } else {
      column++;
    }
  }
  return pairs;
}

/** Keys that appear once on each side of a stretch, in an order both sides share. */
function uniquePairs(old: AlignItem[], now: AlignItem[], stretch: Stretch): Pair[] {
  const seen = new Map<string, { old: number[]; now: number[] }>();
  const note = (items: AlignItem[], side: 'old' | 'now', from: number, to: number): void => {
    for (let index = from; index < to; index++) {
      const places = seen.get(items[index].key) ?? { old: [], now: [] };
      places[side].push(index);
      seen.set(items[index].key, places);
    }
  };
  note(old, 'old', stretch.oldFrom, stretch.oldTo);
  note(now, 'now', stretch.nowFrom, stretch.nowTo);

  const ends: number[] = [];
  const chain: Array<{ pair: Pair; before: number }> = [];
  for (const places of seen.values()) {
    if (places.old.length !== 1 || places.now.length !== 1) {
      continue;
    }
    const pair: Pair = [places.old[0], places.now[0]];
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (chain[ends[middle]].pair[1] < pair[1]) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    chain.push({ pair, before: low > 0 ? ends[low - 1] : -1 });
    ends[low] = chain.length - 1;
  }
  const pairs: Pair[] = [];
  for (let at = ends[ends.length - 1] ?? -1; at >= 0; at = chain[at].before) {
    pairs.unshift(chain[at].pair);
  }
  return pairs;
}

/**
 * Pairs the items that are the same on both sides. The equal start and end are taken off first;
 * what is left goes through a longest common subsequence, split at items that appear only once
 * when it is too long for that. Ties go to the earliest match, so many equal short paragraphs
 * always align the same way.
 */
function equalPairs(old: AlignItem[], now: AlignItem[], tick: Tick) {
  const pairs: Pair[] = [];
  let truncated = false;
  const visit = (stretch: Stretch): void => {
    let { oldFrom, oldTo, nowFrom, nowTo } = stretch;
    const tail: Pair[] = [];
    while (oldFrom < oldTo && nowFrom < nowTo && old[oldFrom].key === now[nowFrom].key) {
      pairs.push([oldFrom++, nowFrom++]);
    }
    while (oldFrom < oldTo && nowFrom < nowTo && old[oldTo - 1].key === now[nowTo - 1].key) {
      tail.push([--oldTo, --nowTo]);
    }
    const inner: Stretch = { oldFrom, oldTo, nowFrom, nowTo };
    const height = oldTo - oldFrom;
    const width = nowTo - nowFrom;
    if (height > 0 && width > 0) {
      tick();
      if ((height + 1) * (width + 1) <= MAX_TABLE) {
        pairs.push(...commonPairs(old, now, inner, tick));
      } else {
        const anchors = uniquePairs(old, now, inner);
        truncated ||= anchors.length === 0;
        let from: Pair = [oldFrom, nowFrom];
        for (const anchor of anchors) {
          visit({ oldFrom: from[0], oldTo: anchor[0], nowFrom: from[1], nowTo: anchor[1] });
          pairs.push(anchor);
          from = [anchor[0] + 1, anchor[1] + 1];
        }
        if (anchors.length > 0) {
          visit({ oldFrom: from[0], oldTo, nowFrom: from[1], nowTo });
        }
      }
    }
    pairs.push(...tail.reverse());
  };
  visit({ oldFrom: 0, oldTo: old.length, nowFrom: 0, nowTo: now.length });
  return { pairs, truncated };
}

type Words = Map<string, number>;

function countWords(text: string): Words {
  const words: Words = new Map();
  for (const word of text.toLowerCase().split(' ')) {
    if (word) {
      words.set(word, (words.get(word) ?? 0) + 1);
    }
  }
  return words;
}

const total = (words: Words): number => [...words.values()].reduce((sum, count) => sum + count, 0);

/** The share of words two texts have in common, 0 to 1. */
function similarity(old: Words, now: Words): number {
  let shared = 0;
  for (const [word, count] of old) {
    shared += Math.min(count, now.get(word) ?? 0);
  }
  const all = total(old) + total(now);
  return all > 0 ? (2 * shared) / all : 0;
}

/** Pairs changed items by how much of their text they share, keeping the order. */
function similarPairs(old: AlignItem[], now: AlignItem[], stretch: Stretch): Pair[] {
  const { oldFrom, oldTo, nowFrom, nowTo } = stretch;
  const height = oldTo - oldFrom;
  const width = nowTo - nowFrom;
  if (height * width > MAX_SIMILARITY || height * width === 0) {
    return [];
  }
  const oldWords = old.slice(oldFrom, oldTo).map(({ text }) => countWords(text));
  const nowWords = now.slice(nowFrom, nowTo).map(({ text }) => countWords(text));
  const gains = oldWords.map((words, row) =>
    nowWords.map((other, column) => {
      const sameKind = old[oldFrom + row].kind === now[nowFrom + column].kind;
      const gain = sameKind ? similarity(words, other) : 0;
      return gain >= MIN_SIMILARITY ? gain : 0;
    }),
  );
  const best = Array.from({ length: height + 1 }, () => new Array<number>(width + 1).fill(0));
  for (let row = height - 1; row >= 0; row--) {
    for (let column = width - 1; column >= 0; column--) {
      const gain = gains[row][column];
      const paired = gain > 0 ? gain + best[row + 1][column + 1] : 0;
      best[row][column] = Math.max(paired, best[row + 1][column], best[row][column + 1]);
    }
  }
  const pairs: Pair[] = [];
  let row = 0;
  let column = 0;
  while (row < height && column < width) {
    const gain = gains[row][column];
    if (gain > 0 && best[row][column] === gain + best[row + 1][column + 1]) {
      pairs.push([oldFrom + row++, nowFrom + column++]);
    } else if (best[row + 1][column] >= best[row][column + 1]) {
      row++;
    } else {
      column++;
    }
  }
  return pairs;
}

/** What lies between two pairs: first with first while the kinds agree, the rest is on its own. */
function restSteps(old: AlignItem[], now: AlignItem[], stretch: Stretch): AlignStep[] {
  const steps: AlignStep[] = [];
  let { oldFrom, nowFrom } = stretch;
  while (oldFrom < stretch.oldTo && nowFrom < stretch.nowTo) {
    if (old[oldFrom].kind !== now[nowFrom].kind) {
      break;
    }
    steps.push({ old: oldFrom++, now: nowFrom++ });
  }
  for (; oldFrom < stretch.oldTo; oldFrom++) {
    steps.push({ old: oldFrom });
  }
  for (; nowFrom < stretch.nowTo; nowFrom++) {
    steps.push({ now: nowFrom });
  }
  return steps;
}

/** Walks the stretches between pairs, then the last one, handing each pair over after its own. */
function between(
  pairs: Pair[],
  { oldFrom, oldTo, nowFrom, nowTo }: Stretch,
  onStretch: (stretch: Stretch) => void,
  onPair: (pair: Pair) => void,
): void {
  let from: Pair = [oldFrom, nowFrom];
  for (const pair of pairs) {
    onStretch({ oldFrom: from[0], oldTo: pair[0], nowFrom: from[1], nowTo: pair[1] });
    onPair(pair);
    from = [pair[0] + 1, pair[1] + 1];
  }
  onStretch({ oldFrom: from[0], oldTo, nowFrom: from[1], nowTo });
}

/**
 * Lines up two sequences: equal items first, then changed ones by the words they share, then by
 * position. What stays alone was removed or added.
 */
export function align(old: AlignItem[], now: AlignItem[], tick: Tick): Alignment {
  const { pairs, truncated } = equalPairs(old, now, tick);
  const steps: AlignStep[] = [];
  const addPair = ([oldAt, nowAt]: Pair): void => {
    steps.push({ old: oldAt, now: nowAt });
  };
  const whole = { oldFrom: 0, oldTo: old.length, nowFrom: 0, nowTo: now.length };
  between(
    pairs,
    whole,
    (stretch) => {
      tick();
      const similar = similarPairs(old, now, stretch);
      const addRest = (rest: Stretch): void => {
        steps.push(...restSteps(old, now, rest));
      };
      between(similar, stretch, addRest, addPair);
    },
    addPair,
  );
  return { steps, truncated };
}
