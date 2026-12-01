import { describe, expect, it } from 'vitest';

import { PileUpkeep } from '../PileUpkeep';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import {
  withAcquired,
  withDeath,
  withoutPile,
  withReach,
  type DeathPiles
} from '../../../shared/deathPile';
import { HOUR_MS } from '../../../shared/values';
import type { RoomId } from '../../../shared/world';

/* The user, 2026-12-01: what is still missing six hours after the pick-up is forgotten. */

const DIED_AT = 1_000_000;
const STABLE = { map: 8, number: 915, name: 'Ancient Stronghold, Stable' };
const REACH = ['8/915', '8/916'] as RoomId[];
const NO_COINS = { runic: 0, platinum: 0, gold: 0, silver: 0, copper: 0 };

function setup(piles: DeathPiles, world = true) {
  let state: CharacterState = { ...structuredClone(EMPTY_CHARACTER), deathPiles: piles };
  let now = DIED_AT;
  const notices: string[] = [];
  const asked: Array<[RoomId, number]> = [];
  const amend = (change: (held: DeathPiles) => DeathPiles): void => {
    state = { ...state, deathPiles: change(state.deathPiles) };
  };
  const upkeep = new PileUpkeep(
    (from, moves) => {
      asked.push([from, moves]);
      return world ? new Map(REACH.map((room, at) => [room, at])) : null;
    },
    {
      reach: (death, rooms) => amend((held) => withReach(held, death, rooms)),
      forget: (death) => amend((held) => withoutPile(held, death))
    },
    { notice: (message) => notices.push(message) },
    () => now
  );
  return {
    upkeep,
    notices,
    asked,
    piles: () => state.deathPiles,
    run: (at: number): boolean => {
      now = at;
      return upkeep.onCharacter(state);
    }
  };
}

const died = (): DeathPiles =>
  withDeath([], STABLE, { names: ['torch', 'torch', 'rope'], coins: NO_COINS }, DIED_AT);

describe('PileUpkeep', () => {
  it('sweeps a new list’s reach once, by the tuned moves', () => {
    const { run, piles, asked } = setup(died());
    expect(run(DIED_AT + 1)).toBe(true);
    expect(piles()[0]!.reach).toEqual(REACH);
    expect(asked).toEqual([['8/915', tuning().deathPile.spillMoves]]);
    expect(run(DIED_AT + 2)).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('leaves the reach unswept with no realm data, and asks again', () => {
    const { run, piles, asked } = setup(died(), false);
    expect(run(DIED_AT + 1)).toBe(false);
    expect(run(DIED_AT + 2)).toBe(false);
    expect(piles()[0]!.reach).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it('forgets what is still missing six hours after the pick-up, and says what', () => {
    const acquired = withAcquired(withReach(died(), DIED_AT, REACH), DIED_AT, DIED_AT + 60_000);
    const { run, piles, notices } = setup(acquired);
    expect(run(DIED_AT + 60_000 + 6 * HOUR_MS - 1)).toBe(false);
    expect(piles()).toHaveLength(1);
    expect(run(DIED_AT + 60_000 + 6 * HOUR_MS)).toBe(true);
    expect(piles()).toEqual([]);
    expect(notices).toEqual([
      t('automation.deathPile.forgotten', { room: STABLE.name, items: '2 torch, rope', hours: 6 })
    ]);
  });

  it('keeps a list whose pile was never gone back to', () => {
    const { run, piles, notices } = setup(withReach(died(), DIED_AT, REACH));
    expect(run(DIED_AT + 48 * HOUR_MS)).toBe(false);
    expect(piles()).toHaveLength(1);
    expect(notices).toEqual([]);
  });
});
