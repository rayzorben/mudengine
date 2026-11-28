import { describe, expect, it } from 'vitest';

import {
  asHuntEvaluateAsk,
  asHuntScoreAsk,
  asHuntSearchAllAsk,
  asHuntSearchAsk,
  asHuntSwapsAsk,
  HUNT_PLAN_LIMITS
} from '../huntPlan';
import { asHuntSaved, NO_HUNT_SAVED } from '../huntSaved';

/** A character as the planner page saved one: a record, its owned items by number. */
const char = {
  level: 20,
  cls: 3,
  race: 2,
  align: 'neutral',
  base: { str: 60, agi: 55, int: 40, wil: 45, hea: 70, chm: 30 },
  hp: 180,
  owned: { 12: 1, 40: 2 }
};

const saved = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'c1',
  name: 'Festus',
  guessed: false,
  char,
  sets: [
    { name: 'Wearing now', gear: { head: 12, weapon: 40 } },
    { name: 'Best at the tube', gear: {} }
  ],
  active: 1,
  party: [],
  excluded: [7],
  noLimited: true,
  lair: '4-1-9',
  loop: null,
  ...over
});

const document = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  savedAt: 1764300000000,
  current: 'c1',
  chars: [saved(), saved({ id: 'c2', name: 'Cretin', party: ['c1'] })],
  rounds: 1500,
  sort: 'active',
  kind: 'loops',
  filter: { q: '', min: 0, hideUnsafe: true, hideGated: true, maxRest: 100, maxLoss: 100 },
  ...over
});

describe("the hunting planner's saved characters, read at the boundary", () => {
  it('reads a document whole, each character typed', () => {
    const read = asHuntSaved(document());
    expect(read?.chars.map((one) => one.name)).toEqual(['Festus', 'Cretin']);
    expect(read?.chars[0]?.sets[1]).toEqual({ name: 'Best at the tube', gear: {} });
    expect(read?.chars[0]?.char.owned).toEqual([
      [12, 1],
      [40, 2]
    ]);
    expect(read?.chars[1]?.party).toEqual(['c1']);
    expect(read?.current).toBe('c1');
  });

  it('reads back what it gave, so a save and a load change nothing', () => {
    const once = asHuntSaved(document());
    expect(once).not.toBeNull();
    expect(asHuntSaved(JSON.parse(JSON.stringify(once)))).toEqual(once);
    expect(asHuntSaved(JSON.parse(JSON.stringify(NO_HUNT_SAVED)))).toEqual(NO_HUNT_SAVED);
  });

  it('drops a reference to a character the document does not hold', () => {
    const read = asHuntSaved(
      document({
        current: 'gone',
        chars: [saved({ party: ['c1', 'c9', 'c2', 'c2'] }), saved({ id: 'c2' })]
      })
    );
    // Itself, a character that is not saved and a second mention all go.
    expect(read?.chars[0]?.party).toEqual(['c2']);
    expect(read?.current).toBe('c1');
  });

  it('refuses a document out of shape', () => {
    const refused: Array<Record<string, unknown>> = [
      document({ chars: [saved(), saved()] }),
      document({ chars: [saved({ sets: [] })] }),
      document({ chars: [saved({ active: 2 })] }),
      document({ chars: [saved({ char: { ...char, level: 'twenty' } })] }),
      document({ chars: [saved({ excluded: [1.5] })] }),
      document({ chars: [saved({ lair: 7 })] }),
      document({ sort: 'cheapest' }),
      document({ kind: 'rooms' }),
      document({ rounds: 0 }),
      document({ filter: { q: '' } })
    ];
    // The control: the document these are each one change from is read.
    expect(asHuntSaved(document())).not.toBeNull();
    for (const one of refused) expect(asHuntSaved(one)).toBeNull();
    expect(asHuntSaved(null)).toBeNull();
    expect(asHuntSaved([])).toBeNull();
  });
});

describe("the hunting planner's asks, read at the boundary", () => {
  const member = { name: 'Festus', char, gear: { head: 12 } };
  const scope = { excluded: [7], noLimited: false };

  it('reads each ask as its typed value', () => {
    expect(asHuntEvaluateAsk({ members: [member], rounds: 1500 })?.members[0].gear).toEqual({
      head: 12
    });
    expect(asHuntSwapsAsk({ members: [member], rounds: 900, lair: '4-1-9', ...scope })?.lair).toBe(
      '4-1-9'
    );
    expect(
      asHuntSearchAsk({ members: [member], lair: '4-1-9', quick: true, ...scope })?.quick
    ).toBe(true);
    expect(
      asHuntScoreAsk({ members: [member], rounds: 1500, spot: { loop: 'Tube' }, gears: [{}] })?.spot
    ).toEqual({ loop: 'Tube' });
    expect(
      asHuntSearchAllAsk({ members: [member], pool: ['4-1-9', '4-2-2'], ...scope })?.pool
    ).toEqual(['4-1-9', '4-2-2']);
  });

  it('refuses an ask with nobody in it, a character it cannot price, or more than it may carry', () => {
    expect(asHuntEvaluateAsk({ members: [], rounds: 1500 })).toBeNull();
    expect(asHuntEvaluateAsk({ members: [{ ...member, char: {} }], rounds: 1500 })).toBeNull();
    expect(asHuntEvaluateAsk({ members: [member], rounds: 1.5 })).toBeNull();
    expect(
      asHuntEvaluateAsk({ members: [member], rounds: HUNT_PLAN_LIMITS.rounds + 1 })
    ).toBeNull();
    expect(asHuntSwapsAsk({ members: [member], rounds: 900, lair: '', ...scope })).toBeNull();
    expect(asHuntSearchAsk({ members: [member], lair: '4-1-9', quick: 1, ...scope })).toBeNull();
    // A spot is one lair or one loop, never both.
    expect(
      asHuntScoreAsk({
        members: [member],
        rounds: 1500,
        spot: { lair: '4-1-9', loop: 'Tube' },
        gears: []
      })
    ).toBeNull();
    const pool = Array.from({ length: HUNT_PLAN_LIMITS.pool + 1 }, (_, i) => `1-${i}-${i}`);
    expect(asHuntSearchAllAsk({ members: [member], pool, ...scope })).toBeNull();
    expect(asHuntSearchAllAsk({ members: [member], pool: ['4-1-9'], excluded: ['x'] })).toBeNull();
  });
});
