import { afterEach, describe, expect, it } from 'vitest';

import { ExpPaceWatch } from '../ExpPaceWatch';
import { t } from '../../app/i18n';
import { followStop, personStop } from '../personStop';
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

  function make(away: boolean, status: LoopStatus, at: number, reason: string | null = null) {
    let published = 0;
    // The quarter hour before `at` has been watched.
    let now = at - 15 * MINUTE;
    const parts = {
      tracker: { current: { tally: night() } },
      attendance: { away },
      loops: { progress: { status, reason } }
    };
    watch = new ExpPaceWatch(
      parts.tracker,
      parts.attendance,
      parts.loops,
      () => (published += 1),
      () => now
    );
    watch.read();
    now = at;
    return {
      watch,
      parts,
      later: (minutes: number) => (now += minutes * MINUTE),
      published: () => published
    };
  }

  it('reads the slump as slow on a loop nobody is playing, and says so once', () => {
    const w = make(true, 'stopped', START + 640 * MINUTE);
    w.watch.read();
    expect(w.watch.current.kind).toBe('slow');
    expect(w.published()).toBe(1);
    // Read again with the same figure on the pill: nothing is published.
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

  it('judges nothing on a loop the player stopped, nor until a quarter hour after it starts again', () => {
    const w = make(true, 'stopped', START + 640 * MINUTE, personStop(null));
    w.watch.read();
    expect(w.watch.current.kind).toBe('unknown');
    w.parts.loops.progress = { status: 'running', reason: null };
    w.watch.read();
    w.later(14);
    w.watch.read();
    expect(w.watch.current.kind).toBe('unknown');
    w.later(1);
    w.watch.read();
    expect(w.watch.current.kind).toBe('slow');
  });

  it.each([
    ['another player told to stop', () => personStop('Brakkle')],
    ['sent on a route', () => t('session.loop.stoppedForRoute')],
    ['sent back', () => t('session.back.stoppedForBack')],
    ['moved by hand', () => t('automation.walk.reasonPlayerTookOver')]
  ])('judges nothing on a loop %s', (_, reason) => {
    const w = make(true, 'stopped', START + 640 * MINUTE, reason());
    w.watch.read();
    expect(w.watch.current.kind).toBe('unknown');
  });

  it.each([
    ['a follower, who still earns with the party', () => followStop('Festus')],
    ['a loop waiting for the party', () => t('session.loop.pausedForRemote', { who: 'Yang' })]
  ])('still judges %s', (_, reason) => {
    const w = make(true, 'stopped', START + 640 * MINUTE, reason());
    w.watch.read();
    expect(w.watch.current.kind).toBe('slow');
  });

  it('puts the judgement down on a reset, and publishes that', () => {
    const w = make(true, 'running', START + 640 * MINUTE);
    w.watch.read();
    w.watch.reset();
    expect(w.watch.current.kind).toBe('unknown');
    expect(w.published()).toBe(2);
  });
});
