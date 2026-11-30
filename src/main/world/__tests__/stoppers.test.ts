import { describe, expect, it } from 'vitest';

import {
  hurtsUnstopped,
  stopperHeld,
  stoppersAlong,
  type StopperRealm
} from '../navigation/stoppers';
import type { SpellHazard } from '../../../shared/world';

/* The Silver River's spell on gmud: 15 a tick, stopped by four boats. */
const RIVER: SpellHazard = { damage: 15, avoidedBy: [690, 691, 1181, 3609] };
/* The desert's: 13 a tick, stopped by the sunstone wristband or the waterskin's spell 711. */
const DESERT: SpellHazard = {
  damage: 13,
  reach: { damage: [{ fails: [1180], wards: [711] }] }
};
const NAMES: Record<number, string> = {
  283: 'waterskin',
  690: 'log raft',
  691: 'wooden skiff',
  1180: 'sunstone wristband',
  1181: 'silverbark canoe'
};

const realm: StopperRealm = {
  roomSpell: (room) =>
    room.startsWith('river')
      ? { id: 753, name: 'river damage', hazard: RIVER }
      : room === 'pool'
        ? { id: 711, name: 'drowning', hazard: { damage: 5 } }
        : room === 'desert'
          ? { id: 683, name: 'desert spell', hazard: DESERT }
          : null,
  itemName: (item) => NAMES[item],
  itemsCasting: (spell) => (spell === 711 ? [{ id: 283 }] : [])
};

describe('what a way wants carried against its rooms’ spells', () => {
  it('folds the rooms of one spell, names only the items the realm names, and skips a spell nothing stops', () => {
    const way = stoppersAlong(['dock', 'river1', 'river2', 'pool', 'river3'], realm);
    expect(way).toEqual([
      {
        spell: 753,
        name: 'river damage',
        items: [
          { id: 690, name: 'log raft' },
          { id: 691, name: 'wooden skiff' },
          { id: 1181, name: 'silverbark canoe' }
        ]
      }
    ]);
  });

  /*
   * Soul bought two waterskins for the saracen fortress and the walk then
   * refused: nothing sold the sunstone wristband (2026-11-30). The item whose
   * use casts the ward is a stopper too, and holding it settles the spell.
   */
  it('counts the item whose use casts the ward as this character’s own, never a member’s', () => {
    const [desert] = stoppersAlong(['desert'], realm);
    expect(desert?.items).toEqual([{ id: 1180, name: 'sunstone wristband' }]);
    expect(desert?.ownItems).toEqual([{ id: 283, name: 'waterskin' }]);
    expect(stopperHeld(desert!, [283])).toBe(true);
    const unwarded = stoppersAlong(['desert'], { ...realm, itemsCasting: () => [] });
    expect(unwarded[0]).toEqual({
      spell: 683,
      name: 'desert spell',
      items: [{ id: 1180, name: 'sunstone wristband' }]
    });
    expect(stopperHeld(unwarded[0]!, [283])).toBe(false);
  });

  it('is held by any one of them, and never by an unlisted pack', () => {
    const [river] = stoppersAlong(['river1'], realm);
    expect(stopperHeld(river!, [1181])).toBe(true);
    expect(stopperHeld(river!, [5])).toBe(false);
    expect(stopperHeld(river!, null)).toBe(false);
  });

  it('hurts without a stopper or a stated ward, and not with one', () => {
    expect(hurtsUnstopped(RIVER, [], [])).toBe(true);
    expect(hurtsUnstopped(RIVER, null, [])).toBe(true);
    expect(hurtsUnstopped(RIVER, [690], [])).toBe(false);
    expect(hurtsUnstopped({ avoidedBySpell: [3], damage: 15 }, [], [3])).toBe(false);
    // Only a stated figure: a chain the reader could not follow keeps its price.
    expect(hurtsUnstopped({ unread: true, avoidedBy: [1180] }, [], [])).toBe(false);
    expect(hurtsUnstopped({ summons: true }, [], [])).toBe(false);
  });
});
