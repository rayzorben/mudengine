import { describe, expect, it, vi } from 'vitest';

import { t } from '../../../app/i18n';
import { EMPTY_CHARACTER, type CharacterState } from '../../../../shared/character';
import type { Route } from '../../../../shared/world';
import { at, CONFIG, moves, routeOf, stepOf, turn, useRigs, wire } from './walking';

/*
 * A walk that can no longer tell its room (2026-12-11): Festus, afraid in
 * Paradigm's Black Wasteland, was moved from 3/731 to 3/732 with an `s`
 * unanswered. The room read as that step's, `There is no exit in that
 * direction!` then answered the `s` with no move owed, and the run stopped
 * where `rm` printed `Location:` a minute later. Each test is red under the
 * mutation named beside it.
 */

const walkerOn = useRigs();

/** 1/1 -s-> 1/2 -s-> 1/3. */
const SOUTH: Route = routeOf(stepOf(1, 2, 's'), stepOf(2, 3, 's', { name: 'Bank of Godfrey' }));

/** On from the room the realm names: one step west to the old destination. */
const ONWARD: Route = routeOf(stepOf(9, 3, 'w', { name: 'Bank of Godfrey' }));

/** A room block the client cannot place: `rooms` rooms share its name and exits. */
const unplaced = (rooms: number, arrival = 1): CharacterState =>
  at(null, null, {
    room: { ...structuredClone(EMPTY_CHARACTER.room), ambiguous: rooms, arrival }
  });

const located = (): ReturnType<typeof wire> => wire('user-profile', { map: '1', room: '9' });

/** A walk whose first step was answered and whose second is refused with no move owed. */
function refusedUnowed(events: Parameters<typeof walkerOn>[0] = {}) {
  let asks = 0;
  const replans: string[] = [];
  const made = walkerOn({
    pendingMoves: () => 0,
    locate: () => {
      asks += 1;
      return true;
    },
    replan: (to) => {
      replans.push(to);
      return ONWARD;
    },
    ...events
  });
  made.walker.start(SOUTH, at(1, 1));
  vi.advanceTimersByTime(50);
  made.walker.onCharacter(at(1, 2));
  vi.advanceTimersByTime(2_000);
  expect(moves(made.sent)).toEqual(['s', 's']);
  made.walker.onBlock(wire('direction-failed'));
  return { ...made, asks: () => asks, replans };
}

describe('a refusal no step of the walk is owed', () => {
  // Mutant: `Barriers.onRefusedStep` stopping as before, without `askWhere`.
  it('asks where the character is and walks on from the room the realm names', () => {
    const { walker, sent, notices, asks, replans } = refusedUnowed();
    expect(asks()).toBe(1);
    expect(walker.progress.status).toBe('walking');
    expect(notices).toContain(t('automation.walk.refusedAsking'));

    // The room held is no longer believed: a status line in it plans nothing.
    walker.onCharacter(at(1, 2));
    vi.advanceTimersByTime(2_000);
    expect(replans).toEqual([]);
    expect(moves(sent)).toEqual(['s', 's']);

    walker.onBlock(located());
    walker.onCharacter(at(1, 9));
    vi.advanceTimersByTime(2_000);
    expect(replans).toEqual(['1/3']);
    expect(walker.progress.status).toBe('walking');
    expect(moves(sent).at(-1)).toBe('w');
  });

  // Mutant: `Lost.heard` without the read on the next turn, so the walk waits out its bound.
  it('reads the room once the answer is in, where it changed nothing the session pushes', () => {
    let now = at(1, 2);
    const { walker, sent, replans } = refusedUnowed({ stateNow: () => now });
    walker.onBlock(located());
    now = at(1, 9);
    vi.advanceTimersByTime(1);
    expect(replans).toEqual(['1/3']);
    vi.advanceTimersByTime(2_000);
    expect(walker.progress.status).toBe('walking');
    expect(moves(sent).at(-1)).toBe('w');
  });

  // Mutant: `Lost.arm` without the stop, so a walk nobody answers stays walking.
  it('stops as lost when nothing answers', () => {
    const { walker, asks } = refusedUnowed();
    expect(asks()).toBe(1);
    expect(walker.progress.status).toBe('walking');
    vi.advanceTimersByTime(CONFIG.walk.stepTimeoutMs);
    turn();
    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(t('automation.walk.reasonAmbiguous'));
  });

  // Mutant: `Lost.settle` after the fight's hold in `Walker.onCharacter`, so the fight
  // over, the journey is planned from the room the refusal showed to be wrong.
  it('plans nothing from the room held when a fight starts during the wait', () => {
    const { walker, sent, replans } = refusedUnowed({ willFight: () => true });
    walker.onCharacter(at(1, 2, { inCombat: true }));
    walker.onCharacter(at(1, 2));
    vi.advanceTimersByTime(2_000);
    expect(replans).toEqual([]);
    expect(walker.progress.status).toBe('walking');

    walker.onBlock(located());
    walker.onCharacter(at(1, 9, { inCombat: true }));
    expect(replans).toEqual(['1/3']);
    // The fight holds the step out of the room the realm named.
    vi.advanceTimersByTime(2_000);
    expect(moves(sent)).toEqual(['s', 's']);
    walker.onCharacter(at(1, 9));
    vi.advanceTimersByTime(4_000);
    expect(moves(sent).at(-1)).toBe('w');
  });

  // Mutant: `Walker.start` without `Lost.drop`, so the old wait reads every block and
  // state of the walk played next and no step of it is confirmed.
  it('leaves nothing waiting for the walk started after a stop', () => {
    const { walker, sent } = refusedUnowed();
    walker.stop('stopped by hand');
    walker.start(SOUTH, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    vi.advanceTimersByTime(2_000);
    expect(moves(sent)).toEqual(['s', 's', 's', 's']);
    expect(walker.progress.done).toBe(1);
  });

  // Mutant: `askWhere` told the walk's silence, so a loop's leg asks with no reason recorded.
  it("says why it asks on a loop's leg too", () => {
    const { walker, notices } = walkerOn({ pendingMoves: () => 0, locate: () => true });
    walker.start(SOUTH, at(1, 1), { quiet: true });
    vi.advanceTimersByTime(50);
    walker.onBlock(wire('direction-failed'));
    expect(notices).toContain(t('automation.walk.refusedAsking'));
  });

  // Mutant: `Lost.heard` returning false, so a block during the wait is acted on.
  it('acts on no other block while it waits', () => {
    const refused: string[] = [];
    const { walker } = refusedUnowed({
      pendingMoves: () => (refused.length === 0 ? 0 : 1),
      refused: (from, direction) => refused.push(`${from}|${direction}`)
    });
    expect(walker.progress.status).toBe('walking');
    refused.push('armed');
    walker.onBlock(wire('direction-failed'));
    expect(refused).toEqual(['armed']);
    expect(walker.progress.status).toBe('walking');
  });
});

describe('a plain step into a room several share', () => {
  // Mutant: the stop in `Walker.onCharacter` without `Lost.unplaced`.
  it('asks once, and plans again from the room that places it', () => {
    let asks = 0;
    const replans: string[] = [];
    const { walker, sent, notices } = walkerOn({
      locate: () => {
        asks += 1;
        return true;
      },
      replan: (to) => {
        replans.push(to);
        return ONWARD;
      }
    });
    walker.start(SOUTH, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(unplaced(44));
    expect(asks).toBe(1);
    expect(walker.progress.status).toBe('walking');
    expect(notices).toContain(t('automation.walk.unplacedAsking'));
    // A status line before the answer neither asks again nor stops.
    walker.onCharacter(unplaced(44));
    expect(asks).toBe(1);

    walker.onCharacter(at(1, 9));
    vi.advanceTimersByTime(2_000);
    expect(replans).toEqual(['1/3']);
    expect(moves(sent).at(-1)).toBe('w');
  });

  // Mutant: `Lost.settle` without the arrival, so a second room nobody can name is never asked about.
  it('asks again from each room it is moved into unplaced', () => {
    let asks = 0;
    const { walker } = walkerOn({
      locate: () => {
        asks += 1;
        return true;
      }
    });
    walker.start(SOUTH, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(unplaced(44, 1));
    walker.onCharacter(unplaced(44, 2));
    expect(asks).toBe(2);
    expect(walker.progress.status).toBe('walking');
  });
});
