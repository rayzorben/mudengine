import { describe, expect, it } from 'vitest';

import { Errands, type ErrandsParts, type ErrandsSession } from '../Errands';
import { worldOf } from '../../world/__tests__/realmFile';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { PortalsShut } from '../../../shared/portalsShut';
import type { Route } from '../../../shared/world';

/*
 * Issue 29: the way around the vortex may fetch an item first, and the errand
 * plans its own legs. From Silvermere the leg to the gnome commander's orb
 * went by the vortex the way had been picked to go around.
 */
const VORTEX: PortalsShut = { kind: 'vortex' };

/** A square with a vortex to the commander, and a road there. */
function errandsWith(shut: PortalsShut | null): Errands {
  const world = worldOf([
    {
      m: 1,
      r: 1,
      n: 'Town Square',
      x: { e: { m: 4, r: 1 } },
      cmd: [{ say: ['go vortex'], to: '7/1' }]
    },
    ...Array.from({ length: 30 }, (_, i) => ({
      m: 4,
      r: i + 1,
      n: 'Long Road',
      x: { e: i === 29 ? { m: 7, r: 1 } : { m: 4, r: i + 2 } }
    })),
    { m: 7, r: 1, n: "Commander's Office", x: {} }
  ]);
  const current: CharacterState = {
    ...EMPTY_CHARACTER,
    room: { ...EMPTY_CHARACTER.room, map: 1, number: 1 },
    vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100 }
  };
  return new Errands(
    {
      world,
      tracker: { current, pendingMoves: 0 },
      combatOn: () => true,
      wardsUsed: () => false,
      lore: new Proxy({}, { get: () => () => null })
    } as unknown as ErrandsParts,
    {
      config: () => DEFAULT_CONFIG.automation,
      family: () => 'greatermud',
      notice: () => undefined,
      odds: () => ({ mob: () => ({ kind: 'unread' }), lair: () => ({ kind: 'unread' }) }),
      rates: () => new Map(),
      watched: () => ({}),
      backstabWeapon: () => null,
      spent: () => [],
      roomCoded: () => null,
      portalsShut: () => shut
    } as unknown as ErrandsSession
  );
}

const stepsOf = (route: Route | string): number | string =>
  typeof route === 'string' ? route : route.steps.length;

describe('the legs walked for a way around the vortex', () => {
  it('fetches an item by the road while the way it is for goes around the vortex', () => {
    // Positive control: an errand for any other way takes the vortex.
    expect(stepsOf(errandsWith(null).planFromHere('7/1', {}, 'trip'))).toBe(1);
    expect(stepsOf(errandsWith(VORTEX).planFromHere('7/1', {}, 'trip'))).toBe(31);
  });

  it("leaves the player's own walk planned beside the errand as it was", () => {
    expect(stepsOf(errandsWith(VORTEX).planFromHere('7/1', {}, 'walk'))).toBe(1);
  });

  it('plans the walk back onto the way around it, and says so on the plan', () => {
    const on = errandsWith(null).planFromHere('7/1', { portalsShut: VORTEX }, 'walk');
    expect(stepsOf(on)).toBe(31);
    expect(typeof on === 'string' ? null : on.portalsShut).toEqual(VORTEX);
  });

  it('finds the nearest room of the way by the road', () => {
    const errands = errandsWith(null);
    const ahead = new Map([
      ['7/1', 1],
      ['4/5', 0]
    ]);
    // Positive control: by the vortex the end of the way is the nearest.
    expect(errands.nearestAhead(ahead)?.room).toBe('7/1');
    expect(errands.nearestAhead(ahead, VORTEX)?.room).toBe('4/5');
  });
});
