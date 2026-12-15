import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tuning } from '../../app/tuning';
import { EMPTY_CHARACTER } from '../../../shared/character';
import { HealFirst } from '../HealFirst';

/** A heal that is due until it goes, and a round whose cast is open, gone or waiting for its answer. */
function build(due = true) {
  const round = { open: true, answering: false, healedAt: null as number | null };
  const lapses: number[] = [];
  const first = new HealFirst({
    heal: {
      selfHealDue: () => due && round.healedAt === null,
      selfHealSentSince: (at) => round.healedAt !== null && round.healedAt >= at
    },
    round: {
      unspent: () => round.open,
      get answering() {
        return round.answering;
      }
    },
    lapse: () => void lapses.push(Date.now())
  });
  const heal = (at: number): void => {
    round.open = false;
    round.answering = true;
    round.healedAt = at;
  };
  return { first, round, heal, lapses };
}

const state = EMPTY_CHARACTER;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('HealFirst', () => {
  it('holds a run for one heal, says when it began, and lets it go once answered', () => {
    const { first, round, heal } = build();
    expect(first.holds(state, 0)).toBe('began');
    expect(first.holds(state, 10)).toBe('held');
    heal(15);
    expect(first.holds(state, 20)).toBe('held');
    expect(first.holding(20)).toBe(true);
    round.answering = false;
    expect(first.holds(state, 30)).toBe('free');
    expect(first.holding(30)).toBe(false);
    // A second round's cast is no second heal in the same hold.
    round.open = true;
    expect(first.holds(state, 40)).toBe('free');
  });

  it('holds nothing with no heal due, or no cast left this round', () => {
    expect(build(false).first.holds(state, 0)).toBe('free');
    const { first, round } = build();
    round.open = false;
    expect(first.holds(state, 0)).toBe('free');
  });

  it('is not let go by another cast answering', () => {
    const { first, round } = build();
    first.holds(state, 0);
    round.answering = true;
    expect(first.holds(state, 10)).toBe('held');
    round.answering = false;
    expect(first.holds(state, 20)).toBe('held');
  });

  it('asks the run again on its own clock, says the lapse once, and the hang-up stops waiting', () => {
    const { first, heal, lapses } = build();
    const limit = tuning().session.healFirstMs;
    first.holds(state, 0);
    heal(5);
    vi.advanceTimersByTime(limit - 1);
    expect(lapses).toEqual([]);
    expect(first.holding(limit - 1)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(lapses).toEqual([limit]);
    expect(first.holding(limit)).toBe(false);
    expect(first.holds(state, limit)).toBe('lapsed');
    expect(first.holds(state, limit + 1)).toBe('free');
  });

  it('has no clock left once dropped, and begins a new hold after', () => {
    const { first, lapses } = build();
    first.holds(state, 0);
    first.drop();
    vi.advanceTimersByTime(tuning().session.healFirstMs * 2);
    expect(lapses).toEqual([]);
    expect(first.holding(0)).toBe(false);
    expect(first.holds(state, 5)).toBe('began');
  });
});
