import { describe, expect, it } from 'vitest';

import { DOING_KINDS, doingOf, type DoingCharacter } from '../doing';
import { NO_LOOP, type LoopHold, type LoopProgress } from '../loops';
import { NO_PARTY_HOLD } from '../partyHold';
import { IDLE_WALK, type WalkHold, type WalkProgress } from '../walk';

const standing: DoingCharacter = { inCombat: false, vitals: { resting: false, meditating: false } };
const held = (hold: WalkHold, over: Partial<WalkProgress> = {}): WalkProgress => ({
  ...IDLE_WALK,
  status: 'walking',
  hold,
  ...over
});
const lap = (hold: LoopHold): LoopProgress => ({ ...NO_LOOP, status: 'running', hold });
const kind = (
  walk: WalkProgress,
  loop: LoopProgress = NO_LOOP,
  character: DoingCharacter = standing
): string => doingOf(character, walk, loop, NO_PARTY_HOLD).kind;

/**
 * One reading of what the character is doing, because the tab's mark and the
 * activity bar both draw it. The order is the whole of it.
 */
describe('what a character is doing', () => {
  it('is idle with nothing walked and nothing wrong', () => {
    expect(kind(IDLE_WALK)).toBe('idle');
  });

  it('is the fight above the rest it interrupted and the walk holding for it', () => {
    const fighting: DoingCharacter = {
      inCombat: true,
      vitals: { resting: true, meditating: false }
    };
    expect(kind(held('health'), lap('health'), fighting)).toBe('fighting');
    // A held walk is a fight too, before the flag arrives.
    expect(kind(held('fight'))).toBe('fighting');
    expect(kind(held('partyFight'))).toBe('partyFighting');
    // A lap's too, above the regen it was waiting for.
    const wait = { kind: 'regen', until: 1, stop: 'Crypt' } as const;
    expect(kind(IDLE_WALK, { ...lap('fight'), wait })).toBe('fighting');
  });

  it("is the server's own rest flag above the walk and the lap", () => {
    const resting: DoingCharacter = {
      inCombat: false,
      vitals: { resting: true, meditating: false }
    };
    const meditating: DoingCharacter = {
      inCombat: false,
      vitals: { resting: false, meditating: true }
    };
    expect(kind(held(null), lap(null), resting)).toBe('resting');
    expect(kind(held(null), lap(null), meditating)).toBe('meditating');
  });

  it('is recovering while a lap or a route waits on its feet for health or mana', () => {
    expect(kind(IDLE_WALK, lap('retreated'))).toBe('recovering');
    expect(kind(IDLE_WALK, lap('mana'))).toBe('recovering');
    expect(kind(held('health'))).toBe('recovering');
    expect(kind(held('trap'))).toBe('recovering');
  });

  it('says what a hold on its feet waits for', () => {
    const need = (walk: WalkProgress, loop: LoopProgress): unknown =>
      doingOf(standing, walk, loop, NO_PARTY_HOLD);
    const mana = { why: 'mana', to: 0.9 } as const;
    expect(need(IDLE_WALK, { ...lap('retreated'), need: mana })).toEqual({
      kind: 'recovering',
      need: mana
    });
    expect(need(held('trap'), NO_LOOP)).toEqual({ kind: 'recovering', need: { why: 'trap' } });
    expect(need(held('waiting'), NO_LOOP)).toEqual({
      kind: 'recovering',
      need: { why: 'unstated' }
    });
  });

  it('is the walk while a run home has the held lap', () => {
    expect(kind(held(null, { pace: 'running' }), lap('retreated'))).toBe('running');
  });

  it('is waiting for the party, never stopped, while the party is stopped for a member', () => {
    const stopped: LoopProgress = { ...NO_LOOP, status: 'stopped' };
    expect(doingOf(standing, IDLE_WALK, stopped, { stoppedAt: 1 }).kind).toBe('regrouping');
    expect(doingOf(standing, IDLE_WALK, stopped, NO_PARTY_HOLD).kind).toBe('stopped');
  });

  it('is waiting for a regen or for the stats, never looping', () => {
    const wait = { kind: 'regen', until: 1, stop: 'Crypt' } as const;
    expect(kind(IDLE_WALK, { ...lap(null), wait })).toBe('regen');
    expect(kind(IDLE_WALK, lap('unread'))).toBe('unread');
  });

  it("names a lap's own holds above the leg under it", () => {
    expect(kind(held(null), lap('errand'))).toBe('shopping');
    expect(kind(held(null), lap('offline'))).toBe('offline');
  });

  it("names each of a walk's holds, never walking", () => {
    expect(kind(held('barrier'))).toBe('blocked');
    expect(kind(held('searching'))).toBe('searching');
    expect(kind(held('dark'))).toBe('lighting');
    expect(kind(held('party'))).toBe('regrouping');
    expect(kind(held('passage'))).toBe('passage');
    expect(kind(held('roomSpell'))).toBe('roomSpell');
  });

  it('names the condition a walk or a lap waits out', () => {
    expect(doingOf(standing, held('blind'), NO_LOOP, NO_PARTY_HOLD)).toEqual({
      kind: 'afflicted',
      hold: 'blind'
    });
    expect(doingOf(standing, IDLE_WALK, lap('afraid'), NO_PARTY_HOLD)).toEqual({
      kind: 'afflicted',
      hold: 'afraid'
    });
  });

  it('is walking or running by the pace, above the lap that planned the leg', () => {
    expect(kind(held(null), lap(null))).toBe('walking');
    expect(kind(held(null, { pace: 'running' }))).toBe('running');
    expect(kind(IDLE_WALK, lap(null))).toBe('looping');
  });

  it('is stopped once a walk or a lap has stopped, and a stopped walk reports no hold', () => {
    expect(kind({ ...IDLE_WALK, status: 'stopped', hold: 'passage' })).toBe('stopped');
    expect(kind(IDLE_WALK, { ...NO_LOOP, status: 'stopped', hold: 'health' })).toBe('stopped');
  });

  it('answers only with a listed kind', () => {
    expect(DOING_KINDS).toContain(kind(held('held')));
  });
});
