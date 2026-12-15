import { afterEach, describe, expect, it } from 'vitest';

import { ExpPaceWatch } from '../ExpPaceWatch';
import type { LoopStatus } from '../../../shared/loops';
import { NO_TALLY, type CombatTally, type ExperienceSample } from '../../../shared/tally';

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 14, 16, 0);

/** Ten hours at 5k exp a minute, then one kill every twelve minutes. */
function night(): CombatTally {
  const samples: ExperienceSample[] = [];
  let total = 0;
  for (let minute = 0; minute < 720; minute += 1) {
    if (minute >= 600 && minute % 12 !== 0) continue;
    total += 5_000;
    samples.push({ at: START + minute * MINUTE, experience: total });
  }
  return { ...NO_TALLY, samples, onlineSince: START };
}

describe('ExpPaceWatch', () => {
  let watch: ExpPaceWatch | null = null;
  afterEach(() => watch?.dispose());

  function make(away: boolean, status: LoopStatus, at: number) {
    let published = 0;
    const now = at;
    const parts = {
      tracker: { current: { tally: night() } },
      attendance: { away },
      loops: { progress: { status } }
    };
    watch = new ExpPaceWatch(
      parts.tracker,
      parts.attendance,
      parts.loops,
      () => (published += 1),
      () => now
    );
    return {
      watch,
      published: () => published
    };
  }

  it('reads the slump as slow on a loop nobody is playing, and says so once', () => {
    const w = make(true, 'stopped', START + 640 * MINUTE);
    w.watch.read();
    expect(w.watch.current.kind).toBe('slow');
    expect(w.published()).toBe(1);
    // A minute on, the pill would draw the same figure: nothing is published.
    w.watch.read();
    expect(w.published()).toBe(1);
  });

  it('judges nothing while somebody is at the keyboard', () => {
    const w = make(false, 'running', START + 640 * MINUTE);
    w.watch.read();
    expect(w.watch.current.kind).toBe('unknown');
    expect(w.published()).toBe(0);
  });

  it('judges nothing with no loop set up, so a parked character is not behind', () => {
    const w = make(true, 'idle', START + 640 * MINUTE);
    w.watch.read();
    expect(w.watch.current.kind).toBe('unknown');
  });

  it('puts the judgement down on a reset, and publishes that', () => {
    const w = make(true, 'running', START + 640 * MINUTE);
    w.watch.read();
    w.watch.reset();
    expect(w.watch.current.kind).toBe('unknown');
    expect(w.published()).toBe(2);
  });
});
