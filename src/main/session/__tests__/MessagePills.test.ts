import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessagePills } from '../MessagePills';
import { tuning } from '../../app/tuning';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { whileResting, type Brief, type Pill } from '../../../shared/pills';

const at = (resting: boolean, number = 657): CharacterState => ({
  ...EMPTY_CHARACTER,
  phase: 'in-game',
  room: { ...EMPTY_CHARACTER.room, map: 3, number },
  vitals: { ...EMPTY_CHARACTER.vitals, resting }
});

const WAITS = 'Bless spells wait until the rest ends.';
const bless = (): Brief => ({
  topic: 'bless-rest',
  look: 'rest',
  text: 'Bless waits',
  end: whileResting(at(true))
});

describe('MessagePills', () => {
  let pushed: (readonly Pill[])[];
  let pills: MessagePills;

  beforeEach(() => {
    vi.useFakeTimers();
    pushed = [];
    pills = new MessagePills((shown) => pushed.push(shown));
  });
  afterEach(() => {
    pills.dispose();
    vi.useRealTimers();
  });

  // Soul, 2027-01-01: `rest`, `mahe`, `rest` printed the bless line once a cast.
  it('keeps one pill up through a heal cast in the middle of a rest', () => {
    pills.show(WAITS, bless());
    pills.observe(at(true));
    pills.observe(at(false));
    vi.advanceTimersByTime(tuning().pills.settleMs - 1);
    pills.observe(at(true));
    vi.advanceTimersByTime(tuning().pills.settleMs * 2);
    expect(pills.current.map((pill) => pill.text)).toEqual(['Bless waits']);
    expect(pushed).toHaveLength(1);
  });

  it('takes it down on a step, and by the clock when the character only stands', () => {
    pills.show(WAITS, bless());
    pills.observe(at(false, 658));
    expect(pills.current).toEqual([]);

    pills.show(WAITS, bless());
    pills.observe(at(false));
    expect(pills.current).toHaveLength(1);
    vi.advanceTimersByTime(tuning().pills.settleMs);
    expect(pushed.at(-1)).toEqual([]);
  });

  it('opens a message in full once, whatever its figures, until it has been quiet a while', () => {
    pills.show('13 hp missing', bless());
    pills.show('66 hp missing', bless());
    expect(pushed.map(([pill]) => pill?.opens)).toEqual([true, false]);
    vi.advanceTimersByTime(tuning().pills.repeatMs);
    pills.show('20 hp missing', bless());
    expect(pills.current[0]?.opens).toBe(true);
  });

  it('puts the most urgent first, and keeps only the connection through a disconnect', () => {
    pills.show(WAITS, bless());
    pills.show('No answer.', { topic: 'link', look: 'trouble', text: 'No', end: () => 'up' });
    expect(pills.current.map((pill) => pill.topic)).toEqual(['link', 'bless-rest']);
    pills.disconnected();
    expect(pills.current.map((pill) => pill.topic)).toEqual(['link']);
    pills.givenUp();
    expect(pills.current).toEqual([]);
  });
});
