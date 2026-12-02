import { describe, expect, it } from 'vitest';

import { chosenEntry, entryKey, flattenLookup } from '../../lib/reference';
// The reading moved into `src/shared/abilities.ts` with `readEffects` when the
// console's own rewrites wanted the same answer (todo 14); the safety decision
// it holds is unchanged and is still asserted here.
import { effectValues } from '@shared/abilities';
import { NO_LOOKUP, type WorldLookup, type WorldSpell } from '@shared/world';

/*
 * The realm repeating a name is not hypothetical: `data-Paradigm-1.9-TEST`
 * carries two spells called `maelstrom` and two called `magic armour`, and a
 * lookup for `ma` returns both of each. A key that is not unique costs React
 * the ability to delete the older of the pair, and the row it drew is left in
 * the document after the answer that held it — dead rows above the live ones,
 * which reads as the highlight being on the wrong line.
 */
const spell = (id: number, name: string, level?: number): WorldSpell =>
  level === undefined ? { id, name } : { id, name, level };

const REPEATED: WorldLookup = {
  ...NO_LOOKUP,
  // Two rows each, with the realm's own ids, exactly as `lookup('ma')` answers.
  spells: [
    spell(292, 'maelstrom', 24),
    spell(1374, 'maelstrom', 24),
    spell(52, 'magic armour', 6),
    spell(875, 'magic armour')
  ]
};

describe('a lookup the realm answered with a repeated name', () => {
  it('still gives every row its own key', () => {
    const entries = flattenLookup(REPEATED);
    const keys = entries.map((entry, index) => entryKey(entry, index));
    expect(entries).toHaveLength(4);
    expect(new Set(keys).size).toBe(keys.length);
  });

  /* Two rows saying the same words are two rows; the answer is not deduped. */
  it('keeps both of them, because the realm said both', () => {
    expect(flattenLookup(REPEATED).map((entry) => entry.name)).toEqual([
      'maelstrom',
      'maelstrom',
      'magic armour',
      'magic armour'
    ]);
  });
});

/*
 * `golden vial` is an item (880 on the local realm) and the spell its
 * `CastsSp` names. Clicked in the item's Effects row it opened the item again
 * (user, 2026-12-02), because the name alone picked the first row.
 */
describe('a name the realm gives to an item and to a spell', () => {
  const entries = flattenLookup({
    ...NO_LOOKUP,
    items: [{ id: 880, name: 'golden vial' }],
    spells: [spell(771, 'golden vial')]
  });

  it('opens as the spell where it was printed as a spell', () => {
    expect(chosenEntry(entries, 'Golden Vial', 'spell')?.kind).toBe('spell');
  });

  it('opens as the first row of that name where the table is not known', () => {
    expect(chosenEntry(entries, 'golden vial')?.kind).toBe('item');
  });

  it('falls back to the name where that table has no such row', () => {
    expect(chosenEntry(entries, 'golden vial', 'mob')?.kind).toBe('item');
  });

  it('is the first match where no row has the name, and null for no answer', () => {
    expect(chosenEntry(entries, 'golden', 'spell')?.kind).toBe('item');
    expect(chosenEntry([], 'golden vial', 'spell')).toBeNull();
  });
});

describe("what a character has learned rides beside the realm's answer", () => {
  it('lands on the monster it names and nowhere else', () => {
    const entries = flattenLookup({
      ...NO_LOOKUP,
      mobs: [
        { name: 'giant rat', hp: 12, disposition: null, uncertain: false, costly: 'never' },
        { name: 'cave rat', hp: 20, disposition: null, uncertain: false, costly: 'never' }
      ],
      learned: { 'giant rat': { kill: 14, survived: 20, kills: 3, at: 1 } },
      fights: {
        'cave rat': {
          fights: 2,
          kills: 2,
          meanMine: 15,
          meanBlows: 3,
          meanMs: null,
          opened: 2,
          followed: 0,
          latest: 5,
          latestKill: 5
        }
      }
    });
    expect(
      entries.map((entry) => (entry.kind === 'mob' ? (entry.fights?.fights ?? null) : 'x'))
    ).toEqual([null, 2]);
    expect(
      entries.map((entry) => (entry.kind === 'mob' ? (entry.learned?.kills ?? null) : 'x'))
    ).toEqual([3, null]);
  });
});

/*
 * Which values a card shows when the realm states several for one id.
 *
 * The realm file records every value every row stated rather than resolving
 * them, because "worst" only means "highest" for a magnitude and the file must
 * not bake a display judgement in (see `BuiltMob.ab`). So the caution lives
 * here, and these are the two halves of it.
 */
describe('reading an effect the realm states more than once', () => {
  /*
   * `zombie` is three rows and they disagree about fire: -100%, -50%, -35%.
   * Listing all three asks the reader to pick, and the reassuring end is the
   * one that gets a character killed — so the least-vulnerable figure is shown,
   * the same choice `hp` makes.
   */
  it('shows the cautious end of a magnitude the rows disagree about', () => {
    expect(effectValues(5, [-100, -50, -35], 'mob')).toEqual([-35]);
    expect(effectValues(3, [100, 125], 'mob')).toEqual([125]);
  });

  /*
   * And never reduces a set. `dwarven warrior` states `MonsGuards` three times
   * — three different monsters that come to help — and a maximum kept one of
   * the three, silently. Same for the two spells a sand dragon is immune to.
   */
  it('keeps every member of a set, because each is a separate fact', () => {
    expect(effectValues(146, [396, 424, 426], 'mob')).toEqual([396, 424, 426]);
    expect(effectValues(139, [40, 45], 'mob')).toEqual([40, 45]);
    // `ClassOk` is the same shape of answer: usable by Mage *and* Priest.
    expect(effectValues(59, [12, 5], 'mob')).toEqual([12, 5]);
  });

  /** An id nothing states is not an id anything has to draw. */
  it('has nothing to say about no values at all', () => {
    expect(effectValues(5, [], 'mob')).toEqual([]);
  });
});

/*
 * And where the realm puts each monster, off the same answer. Keyed by the
 * monster's own name, as the lore and the verdicts are, so the card reads all
 * four out of one round trip.
 */
describe("where a monster is found rides beside the realm's answer", () => {
  it('lands on the monster it names and nowhere else', () => {
    const entries = flattenLookup({
      ...NO_LOOKUP,
      mobs: [
        {
          name: 'wounded messenger',
          hp: 9999,
          disposition: null,
          uncertain: false,
          costly: 'never'
        },
        { name: 'wounded sailor', hp: 30, disposition: null, uncertain: false, costly: 'never' }
      ],
      mobPlaces: {
        'wounded messenger': {
          rooms: 1,
          lairRooms: 0,
          more: 0,
          spawns: [
            {
              via: 'npc',
              roomName: 'Temple Healer',
              count: 1,
              rooms: [{ map: 1, room: 527 }],
              max: null
            }
          ]
        }
      }
    });
    expect(
      entries.map((entry) => (entry.kind === 'mob' ? (entry.places?.rooms ?? null) : 'x'))
    ).toEqual([1, null]);
    const messenger = entries[0];
    expect(messenger?.kind === 'mob' ? messenger.places?.spawns[0]?.roomName : null).toBe(
      'Temple Healer'
    );
  });

  /*
   * A realm that places a monster nowhere contributes no key, and null is what
   * leaves the rows off the card — never an empty list, which would draw a
   * heading over nothing.
   */
  it('is null for a monster the realm places nowhere', () => {
    const entries = flattenLookup({
      ...NO_LOOKUP,
      mobs: [{ name: 'summoned wisp', hp: 5, disposition: null, uncertain: false, costly: 'never' }]
    });
    expect(entries[0]?.kind === 'mob' ? entries[0].places : 'x').toBeNull();
  });
});
