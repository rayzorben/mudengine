import { describe, expect, it } from 'vitest';
import { EMPTY_CHARACTER, type CarriedItem } from '../character';
import { wireItem } from '../entities';
import type { Loadout } from '../gear';
import {
  allowanceLeft,
  expiredSlots,
  freeLoadout,
  lockLoadout,
  nakedAfterDeath,
  releaseSlots,
  startLocks
} from '../gearLocks';

const HOUR = 3_600_000;
const free: Loadout = [
  { slot: 'Finger', item: 'gold ring', at: 1, locked: null },
  { slot: 'Head', item: 'padded helm', at: 1, locked: null },
  { slot: 'Neck', item: 'gold ring', at: 1, locked: null }
];

function carried(name: string, over: Partial<CarriedItem> = {}): CarriedItem {
  return { ...wireItem(name), ...over };
}

describe('gear locks', () => {
  it('locks only what is free, so a second death keeps the first lock', () => {
    const once = lockLoadout(free, 10);
    const twice = lockLoadout(releaseSlots(once, ['Head']), 20);
    expect(twice.map((worn) => worn.locked?.at)).toEqual([10, 20, 10]);
  });

  it('is the same loadout when nothing is free to lock or held to free', () => {
    const held = lockLoadout(free, 10);
    expect(lockLoadout(held, 20)).toBe(held);
    expect(freeLoadout(free, [carried('gold ring')])).toBe(free);
  });

  it('frees one slot per carried copy', () => {
    const held = lockLoadout(free, 10);
    const one = freeLoadout(held, [carried('gold ring')]);
    expect(one.map((worn) => worn.locked === null)).toEqual([true, false, false]);
    const two = freeLoadout(held, [carried('gold ring'), carried('gold ring')]);
    expect(two.map((worn) => worn.locked === null)).toEqual([true, false, true]);
  });

  it('keeps a slot a different worn item fills', () => {
    const held = lockLoadout(free, 10);
    const items = [carried('padded helm'), carried('iron helm', { equipped: true, slot: 'Head' })];
    expect(freeLoadout(held, items)[1]?.locked).not.toBeNull();
  });

  it('frees both rings of a slot of two places once each is carried or worn', () => {
    const rings = lockLoadout(
      [
        { slot: 'Finger', item: 'silver ring', at: 1, locked: null },
        { slot: 'Finger', item: 'moonstone ring', at: 1, locked: null }
      ],
      10
    );
    const back = [
      carried('silver ring'),
      carried('moonstone ring', { equipped: true, slot: 'Finger' })
    ];
    expect(freeLoadout(rings, back).map((worn) => worn.locked)).toEqual([null, null]);
    const spare = [...back, carried('pearl ring', { equipped: true, slot: 'Finger' })];
    expect(freeLoadout(rings, spare)).toBe(rings);
  });

  /* The user, 2026-12-24: "if we are afk it shouldn't time out". */
  it('never runs out while nothing is typed, however long that is', () => {
    const held = lockLoadout(free, 10);
    expect(expiredSlots(held, 1_000 * HOUR, 3 * HOUR)).toEqual([]);
    expect(allowanceLeft(held, 1_000 * HOUR, 3 * HOUR)).toBeNull();
    expect(expiredSlots(held, 10, 0)).toHaveLength(3);
  });

  it('runs the allowance from the first command typed, and a later one does not move it', () => {
    const typed = startLocks(lockLoadout(free.slice(0, 2), 10), 50 * HOUR);
    expect(startLocks(typed, 51 * HOUR)).toBe(typed);
    expect(expiredSlots(typed, 53 * HOUR - 1, 3 * HOUR)).toEqual([]);
    expect(expiredSlots(typed, 53 * HOUR, 3 * HOUR)).toHaveLength(2);
    expect(allowanceLeft(typed, 51 * HOUR, 3 * HOUR)).toBe(2 * HOUR);
    expect(startLocks(free, HOUR)).toBe(free);
  });

  it('waits for the player again after a second death', () => {
    const typed = startLocks(lockLoadout(free, 10), HOUR);
    const again = lockLoadout(typed, 2 * HOUR);
    expect(again.map((worn) => worn.locked)).toEqual(free.map(() => ({ at: 10, from: null })));
  });
});

/* Todo 79: MegaMUD's Hangup If Naked reads the pack listed after the death the locks hold. */
describe('naked after a death', () => {
  const DIED = 100;
  const held = lockLoadout(free, DIED);
  const after = (items: CarriedItem[], listedAt: number | null, loadout: Loadout = held) => ({
    loadout,
    inventory: { ...EMPTY_CHARACTER.inventory, items, listedAt }
  });
  const worn = (name: string, slot: string): CarriedItem => carried(name, { equipped: true, slot });

  it('is naked with nothing worn in a pack listed since the death', () => {
    expect(nakedAfterDeath(after([carried('rope')], DIED + 1))).toBe(true);
  });

  it('counts a lit light as nothing worn, and a worn helm as dressed', () => {
    expect(nakedAfterDeath(after([worn('torch', 'Readied')], DIED + 1))).toBe(true);
    expect(nakedAfterDeath(after([worn('padded helm', 'Head')], DIED + 1))).toBe(false);
  });

  it('does not know before the pack is listed since the latest lock', () => {
    expect(nakedAfterDeath(after([], DIED - 1))).toBeNull();
    expect(nakedAfterDeath(after([], null))).toBeNull();
    const second = lockLoadout(releaseSlots(held, ['Head']), DIED + 50);
    expect(nakedAfterDeath(after([], DIED + 1, second))).toBeNull();
    expect(nakedAfterDeath(after([], DIED + 51, second))).toBe(true);
  });

  it('is not naked with no slot held', () => {
    expect(nakedAfterDeath(after([], DIED + 1, free))).toBe(false);
  });
});

describe('a two-hander in the saved gear', () => {
  // The listing's `(Two handed)` is the weapon hand, so freeing that hand frees it.
  it('frees a Two handed entry when the weapon hand is released', () => {
    const held: Loadout = [
      { slot: 'Two handed', item: 'dragontooth trident', at: 1, locked: { at: 2, from: null } }
    ];
    expect(releaseSlots(held, ['Weapon Hand'])).toEqual([{ ...held[0], locked: null }]);
  });
});
