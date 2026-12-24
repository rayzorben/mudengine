import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../app/i18n';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

import { LoopRetry, type LapCollect, type LoopRetryPorts, type RoomFind } from '../LoopRetry';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { LoopProgress } from '../../../shared/loops';
import { noticeLog } from './noticeLog';

const WAIT = DEFAULT_INTERNAL.tuning.loop.retryAfterMs;
const WHY = 'could not reach Lagoon, Reef from 1/2189: no way there';
const STATE: CharacterState = { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game' };

type Lap = Pick<LoopProgress, 'status' | 'name' | 'stop' | 'laps'>;
const lap = (status: Lap['status'], stop = 1, laps = 0): Lap => ({
  status,
  name: 'Ocean',
  stop,
  laps
});

/**
 * What a test tells the harness up front. `refusals` is how many resumes the
 * lap gives up inside, as `LoopRunner.resume` does on a refused leg: the event
 * first, then the refusal handed back.
 */
interface Told {
  tries?: number;
  refusals?: number;
  walkTo?: LoopRetryPorts['walkTo'];
  resume?: LoopRetryPorts['resume'];
}

/** The retry over ports that answer as told. */
function harness({ tries = 5, refusals = 0, ...over }: Told = {}) {
  const log = noticeLog();
  const calls: string[] = [];
  const told = {
    free: true,
    why: 'a fight is running',
    here: '1/1' as string | null,
    found: 'going' as RoomFind,
    collect: { kind: 'nothing' } as LapCollect,
    collecting: false,
    walking: false,
    refusals
  };
  const restated: string[] = [];
  const ports: LoopRetryPorts = {
    tries: () => tries,
    state: () => STATE,
    held: () => (told.free ? null : told.why),
    here: () => told.here,
    findRoom: (tried, fresh) => {
      calls.push(`find ${tried}${fresh ? ' fresh' : ''}`);
      return told.found;
    },
    roomName: (room) => `Room ${room}`,
    collect: () => {
      calls.push('collect');
      return told.collect;
    },
    collecting: () => told.collecting,
    walkTo: (room) => {
      calls.push(`walk ${room}`);
      told.walking = true;
      return null;
    },
    walking: () => told.walking,
    resume: () => {
      calls.push('resume');
      if (told.refusals === 0) {
        retry.onLap(lap('running'));
        return null;
      }
      told.refusals -= 1;
      retry.gaveUp(WHY);
      return 'no way there';
    },
    restate: (reason) => void restated.push(reason),
    notice: log.notice,
    ...over
  };
  const retry = new LoopRetry(ports);
  retry.onLap(lap('stopped'));
  return { retry, told, calls, restated, ...log };
}

const waiting = (attempt: number, tries = 5): string =>
  t('automation.loopRetry.waiting', { seconds: WAIT / 1000, attempt, tries });

describe('a loop that stopped on failed legs', () => {
  it('is tried again after the wait, each try said, until the lap walks', () => {
    const { retry, calls, notices, kinds, restated } = harness({ refusals: 2 });
    retry.gaveUp(WHY);
    expect(notices).toEqual([waiting(1)]);
    expect(kinds).toEqual(['loop-retry']);
    expect(retry.pending).toBe(true);
    // Positive control: nothing goes before the wait is over.
    vi.advanceTimersByTime(WAIT - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    // The first refusal is observed, then the second, then the lap walks.
    expect(calls).toEqual(['collect', 'resume']);
    expect(notices.at(-1)).toBe(waiting(2));
    vi.advanceTimersByTime(WAIT);
    expect(notices.at(-1)).toBe(waiting(3));
    vi.advanceTimersByTime(WAIT);
    expect(calls.filter((call) => call === 'resume')).toHaveLength(3);
    expect(retry.pending).toBe(false);
    expect(retry.givenUp()).toBe(false);
    expect(restated).toEqual([]);
  });

  it('gives up after the tries, restates the stop, and tries no more', () => {
    const { retry, calls, restated } = harness({ tries: 2, refusals: 9 });
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    expect(retry.givenUp()).toBe(false);
    vi.advanceTimersByTime(WAIT);
    // The second try is observed, and it is the last.
    expect(calls.filter((call) => call === 'resume')).toHaveLength(2);
    expect(retry.givenUp()).toBe(true);
    expect(retry.pending).toBe(false);
    expect(restated).toEqual([t('automation.loopRetry.gaveUp.many', { tries: 2, why: WHY })]);
    vi.advanceTimersByTime(WAIT * 3);
    expect(calls.filter((call) => call === 'resume')).toHaveLength(2);
  });

  it('gives up at once with no tries set, the stop left as it was said', () => {
    const { retry, calls, restated, notices } = harness({ tries: 0 });
    retry.gaveUp(WHY);
    expect(retry.givenUp()).toBe(true);
    expect(retry.pending).toBe(false);
    expect(restated).toEqual([]);
    expect(notices).toEqual([]);
    vi.advanceTimersByTime(WAIT * 2);
    expect(calls).toEqual([]);
  });

  it('says a resume refused before the lap ran, and counts it as a try', () => {
    const answers: Array<string | null> = ['not in the realm', null];
    const { retry, notices, restated } = harness({ resume: () => answers.shift() ?? null });
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    expect(notices.slice(-2)).toEqual([
      t('automation.loopRetry.notResumed', { why: 'not in the realm' }),
      waiting(2)
    ]);
    // The last try refused the same way is said in the restated stop.
    const last = harness({ tries: 1, resume: () => 'not in the realm' });
    last.retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    expect(last.restated).toEqual([
      t('automation.loopRetry.gaveUp.one', { why: 'not in the realm' })
    ]);
    expect(last.notices).toEqual([waiting(1, 1)]);
    expect(restated).toEqual([]);
  });

  it('is not tried after a person stops the character, and says so', () => {
    const { retry, calls, notices, kindOf } = harness();
    retry.gaveUp(WHY);
    expect(retry.pending).toBe(true);
    retry.cancel('you stopped it');
    const said = t('automation.loopRetry.cancelled', { why: 'you stopped it' });
    expect(notices.at(-1)).toBe(said);
    expect(kindOf(said)).toBe('loop-retry');
    expect(retry.pending).toBe(false);
    vi.advanceTimersByTime(WAIT * 2);
    expect(calls).toEqual([]);
  });

  it('is not tried after a step the player typed lands', () => {
    const { retry, calls, notices } = harness();
    retry.gaveUp(WHY);
    retry.notePlayerMoved();
    expect(notices.at(-1)).toBe(
      t('automation.loopRetry.cancelled', { why: t('automation.walk.reasonPlayerTookOver') })
    );
    vi.advanceTimersByTime(WAIT * 2);
    expect(calls).toEqual([]);
  });

  it('waits out a fight at the time of the try, and goes on the first state after it', () => {
    const { retry, told, calls, notices } = harness();
    retry.gaveUp(WHY);
    told.free = false;
    // Before the try is due a fight holds nothing, so nothing is said of it.
    retry.onCharacter(STATE);
    expect(notices).toEqual([waiting(1)]);
    vi.advanceTimersByTime(WAIT);
    expect(calls).toEqual([]);
    expect(retry.pending).toBe(true);
    // Said once, however many states the fight sends.
    retry.onCharacter(STATE);
    retry.onCharacter(STATE);
    const held = t('automation.loopRetry.held', { why: 'a fight is running' });
    expect(notices.filter((line) => line === held)).toHaveLength(1);
    // `*Combat Off*`: the next state finds the character free.
    told.free = true;
    retry.onCharacter(STATE);
    expect(calls).toEqual(['collect', 'resume']);
  });

  it('says each hold once while a walk fights its way along', () => {
    // Festus, 2026-12-09: a supply walk fought at every few rooms, and the
    // due try said its hold about 90 times in seven minutes.
    const { retry, told, calls, notices } = harness();
    retry.gaveUp(WHY);
    told.free = false;
    vi.advanceTimersByTime(WAIT);
    for (let room = 0; room < 6; room += 1) {
      told.why = room % 2 === 0 ? 'the character is moving' : 'a fight is running';
      retry.onCharacter(STATE);
    }
    const said = notices.filter((line) => line !== waiting(1));
    expect(said).toEqual([
      t('automation.loopRetry.held', { why: 'a fight is running' }),
      t('automation.loopRetry.held', { why: 'the character is moving' })
    ]);
    told.free = true;
    retry.onCharacter(STATE);
    expect(calls).toEqual(['collect', 'resume']);
  });

  it('looks again on its own clock where no state comes', () => {
    const { retry, told, calls } = harness();
    retry.gaveUp(WHY);
    told.free = false;
    vi.advanceTimersByTime(WAIT);
    expect(calls).toEqual([]);
    told.free = true;
    vi.advanceTimersByTime(WAIT);
    expect(calls).toEqual(['collect', 'resume']);
  });

  it('is left alone once somebody else walks the lap on', () => {
    const { retry, calls } = harness();
    retry.gaveUp(WHY);
    retry.onLap(lap('running'));
    expect(retry.pending).toBe(false);
    vi.advanceTimersByTime(WAIT * 2);
    expect(calls).toEqual([]);
  });
});

/*
 * Rayzor and Yang, 2026-12-22: White Marble Corridor could not be told from
 * the next one, and the due try stood behind *the room is not known* for 5.3
 * hours: nothing looked for the room, no try was counted, no alert went out.
 */
describe('a room the client has lost', () => {
  it('is found first, and the lap then walked on in the same try', () => {
    const { retry, told, calls } = harness();
    told.here = null;
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    expect(calls).toEqual(['find 1 fresh']);
    expect(retry.pending).toBe(true);
    // A step is unanswered: nothing is looked for across it.
    told.free = false;
    retry.onCharacter(STATE);
    expect(calls).toEqual(['find 1 fresh']);
    told.free = true;
    retry.onCharacter(STATE);
    expect(calls).toEqual(['find 1 fresh', 'find 1']);
    told.here = '1/7';
    retry.onCharacter(STATE);
    expect(calls.slice(2)).toEqual(['collect', 'resume']);
    expect(retry.pending).toBe(false);
  });

  it('counts a try that did not find it, and gives up out loud after the last', () => {
    const { retry, told, calls, restated } = harness({ tries: 2 });
    told.here = null;
    told.found = 'spent';
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT * 2);
    expect(calls).toEqual(['find 1 fresh', 'find 2 fresh']);
    expect(retry.givenUp()).toBe(true);
    const why = t('automation.loopRetry.notFound');
    expect(restated).toEqual([t('automation.loopRetry.gaveUp.many', { tries: 2, why })]);
  });

  it('counts the try where what it waits on never ends, saying what that is', () => {
    const { retry, told, calls, notices } = harness();
    told.here = null;
    told.found = 'waiting';
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    expect(calls).toEqual(['find 1 fresh']);
    // A fight comes and stays.
    told.free = false;
    const { retryFindMs, locateWaitMs } = DEFAULT_INTERNAL.tuning.loop;
    vi.advanceTimersByTime(retryFindMs - locateWaitMs);
    const held = t('automation.loopRetry.held', { why: 'a fight is running' });
    expect(notices.filter((line) => line === held)).toHaveLength(1);
    expect(notices).not.toContain(waiting(2));
    vi.advanceTimersByTime(locateWaitMs * 2);
    expect(notices.at(-1)).toBe(waiting(2));
  });

  it('keeps looking on its own clock where a step prints nothing', () => {
    const { retry, told, calls } = harness();
    told.here = null;
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT + DEFAULT_INTERNAL.tuning.loop.locateWaitMs * 2);
    expect(calls).toEqual(['find 1 fresh', 'find 1', 'find 1']);
  });
});

describe('where a try plans from', () => {
  it('plans the first from here, and walks back to the last planned room for the second', () => {
    const { retry, told, calls, notices } = harness({ refusals: 1 });
    retry.legPlanned('1/7');
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    // Positive control: the first try resumed with no walk back.
    expect(calls).toEqual(['collect', 'resume']);
    vi.advanceTimersByTime(WAIT);
    expect(calls.slice(2)).toEqual(['collect', 'walk 1/7']);
    expect(notices.at(-1)).toBe(t('automation.loopRetry.walkingBack', { room: 'Room 1/7' }));
    expect(retry.pending).toBe(true);
    // Still walking: nothing resumes.
    retry.onCharacter(STATE);
    expect(calls).toHaveLength(4);
    told.walking = false;
    retry.onCharacter(STATE);
    expect(calls.at(-1)).toBe('resume');
    expect(retry.pending).toBe(false);
  });

  it('tries from here where the walk back is refused, saying why', () => {
    const { retry, calls, notices } = harness({ refusals: 1, walkTo: () => 'no way there' });
    retry.legPlanned('1/7');
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT * 2);
    expect(calls.filter((call) => call === 'resume')).toHaveLength(2);
    expect(notices).toContain(
      t('automation.loopRetry.noWalkBack', { room: 'Room 1/7', why: 'no way there' })
    );
  });

  it('walks nowhere when it stands where the leg was planned, or the room is another lap’s', () => {
    const { retry, told, calls } = harness({ refusals: 3 });
    retry.legPlanned('1/7');
    told.here = '1/7';
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT * 2);
    expect(calls.some((call) => call.startsWith('walk'))).toBe(false);
    // Another lap publishes: its first try after two is still no walk to 1/7.
    told.here = '1/1';
    retry.onLap({ status: 'stopped', name: 'Arena', stop: 1, laps: 0 });
    vi.advanceTimersByTime(WAIT);
    expect(calls.some((call) => call.startsWith('walk'))).toBe(false);
  });
});

describe('an item the way needs', () => {
  it('is collected first, and the lap walked on when the trip ends', () => {
    const { retry, told, calls, notices } = harness();
    told.collect = { kind: 'collecting', items: 'log raft' };
    told.collecting = true;
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    expect(calls).toEqual(['collect']);
    expect(notices.at(-1)).toBe(t('automation.loopRetry.collecting', { items: 'log raft' }));
    expect(retry.pending).toBe(true);
    // Positive control: the trip still has the character, and nothing resumes.
    retry.onCharacter(STATE);
    expect(calls).toEqual(['collect']);
    told.collecting = false;
    retry.onCharacter(STATE);
    expect(calls).toEqual(['collect', 'resume']);
  });

  it('says why nothing is collected, and tries the lap anyway', () => {
    const { retry, told, calls, notices } = harness();
    told.collect = { kind: 'refused', why: 'it comes from a fight' };
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT);
    expect(notices).toContain(
      t('automation.loopRetry.notCollected', { why: 'it comes from a fight' })
    );
    expect(calls).toEqual(['collect', 'resume']);
  });
});

describe('the count of tries', () => {
  it('starts again once the lap has reached a stop and walked on', () => {
    const { retry, told, restated } = harness({ tries: 2, refusals: 1 });
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT * 2);
    // Two tries made, and the lap walks. It reaches its stop and steps on.
    retry.legPlanned('1/1');
    retry.onLap(lap('running', 2));
    told.refusals = 9;
    retry.gaveUp(WHY);
    expect(retry.givenUp()).toBe(false);
    expect(retry.pending).toBe(true);
    expect(restated).toEqual([]);
  });

  /*
   * A leg planned on the route worker is refused after the resume returned: the
   * lap skips the stop, still running, and then stops. No leg was walked, so
   * nothing starts again, and the alert comes after the last try.
   */
  it('goes on where the lap only skipped stops it could not reach', () => {
    const { retry, restated } = harness({ tries: 2 });
    retry.gaveUp(WHY);
    for (const stop of [2, 3]) {
      vi.advanceTimersByTime(WAIT);
      retry.onLap(lap('running', stop));
      retry.onLap(lap('stopped', stop));
      retry.gaveUp(WHY);
    }
    expect(retry.givenUp()).toBe(true);
    expect(restated).toEqual([t('automation.loopRetry.gaveUp.many', { tries: 2, why: WHY })]);
  });

  it('starts again once the lap stopped for another reason and somebody walked it on', () => {
    const { retry, told, restated } = harness({ tries: 2, refusals: 1 });
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT * 2);
    // Two tries made, and the lap walks. It is stopped, by Stop's own line or
    // the party's wait, and then played: no `gaveUp` came between.
    retry.onLap(lap('stopped'));
    retry.onLap(lap('running'));
    told.refusals = 9;
    retry.gaveUp(WHY);
    expect(retry.givenUp()).toBe(false);
    expect(retry.pending).toBe(true);
    expect(restated).toEqual([]);
  });

  it('is kept while the lap has reached nothing, so a wall is walked into only so often', () => {
    const { retry, restated } = harness({ tries: 2, refusals: 1 });
    retry.gaveUp(WHY);
    vi.advanceTimersByTime(WAIT * 2);
    // The lap walked on the second try and gives up again before any stop.
    retry.onLap(lap('stopped'));
    retry.gaveUp(WHY);
    expect(retry.givenUp()).toBe(true);
    expect(restated).toEqual([t('automation.loopRetry.gaveUp.many', { tries: 2, why: WHY })]);
  });
});
