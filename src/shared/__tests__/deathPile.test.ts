import { describe, expect, it } from 'vitest';

import type { Coins } from '../character';
import {
  forgettable,
  isDeathPile,
  owed,
  pileReaches,
  withAcquired,
  withDeath,
  withoutPile,
  withPackListed,
  withPileCoins,
  withPileTaken,
  withReach,
  type Carried,
  type DeathPiles
} from '../deathPile';
import type { RoomId } from '../world';

/* The user, 2026-12-01: what a death left on the floor, crossed off as it comes back. */

const STABLE = { map: 8, number: 915, name: 'Ancient Stronghold, Stable' };
const GATE = { map: 1, number: 2150, name: 'Newhaven, Village Entrance' };
const AT_STABLE = '8/915' as RoomId;
const BESIDE = '8/916' as RoomId;
const AT_GATE = '1/2150' as RoomId;
const NO_COINS: Coins = { runic: 0, platinum: 0, gold: 0, silver: 0, copper: 0 };

const carried = (names: string[], coins: Partial<Coins> = {}): Carried => ({
  names,
  coins: { ...NO_COINS, ...coins }
});
const CARRIED = carried(['torch', 'padded helm', 'torch', 'bone key'], { gold: 55, copper: 4 });

const out = (piles: DeathPiles, at = 0): string[] =>
  owed(piles[at]!).map((item) => `${item.left} ${item.name}`);

describe('withDeath', () => {
  it('lists what was carried by name, with how many of each, and the purse', () => {
    const piles = withDeath([], STABLE, CARRIED, 100);
    expect(piles).toHaveLength(1);
    expect(piles[0]).toMatchObject({ map: 8, room: 915, at: 100, settled: false, reach: null });
    expect(piles[0]!.acquiredAt).toBeNull();
    expect(out(piles)).toEqual([
      '2 torch',
      '1 padded helm',
      '1 bone key',
      '55 gold crowns',
      '4 copper farthings'
    ]);
  });

  it('keeps the first list when a second death carried nothing', () => {
    const first = withDeath([], STABLE, CARRIED, 100);
    expect(withDeath(first, GATE, carried([]), 200)).toBe(first);
    // And a second death that carried something is a second list.
    expect(withDeath(first, GATE, carried(['rope']), 200)).toHaveLength(2);
  });

  it('keeps no list for a death in a room the client could not place', () => {
    expect(withDeath([], STABLE, CARRIED, 100)).toHaveLength(1);
    expect(withDeath([], { map: null, number: null, name: null }, CARRIED, 100)).toEqual([]);
  });

  it('counts a purse nothing has read as no coins', () => {
    const unread = { ...NO_COINS, gold: null };
    expect(out(withDeath([], STABLE, { names: ['rope'], coins: unread }, 100))).toEqual(['1 rope']);
  });
});

describe('withPackListed', () => {
  it('takes off what the first listing after the death still carries, once', () => {
    const died = withDeath([], STABLE, carried(['torch', 'torch', 'padded helm']), 100);
    const listed = withPackListed(died, carried(['padded helm']), 150);
    expect(out(listed)).toEqual(['2 torch']);
    expect(listed[0]!.settled).toBe(true);
    // A later listing holding a bought torch crosses nothing off.
    expect(withPackListed(listed, carried(['padded helm', 'torch']), 300)).toBe(listed);
  });

  it('leaves a list alone for a listing from before its death', () => {
    const died = withDeath([], STABLE, CARRIED, 100);
    expect(withPackListed(died, CARRIED, 90)).toBe(died);
  });

  it('does not count a copy picked up before the listing twice', () => {
    const died = withDeath([], STABLE, carried(['torch', 'torch', 'rope']), 100);
    const one = withPileTaken(died, AT_STABLE, 'torch', 1);
    expect(out(withPackListed(one, carried(['torch']), 150))).toEqual(['1 torch', '1 rope']);
  });
});

describe('a pick-up', () => {
  it('crosses the count off, and drops the list once nothing is out', () => {
    let piles = withDeath([], STABLE, carried(['torch', 'torch', 'rope']), 100);
    piles = withPileTaken(piles, AT_STABLE, 'torch', 1);
    expect(out(piles)).toEqual(['1 torch', '1 rope']);
    piles = withPileTaken(piles, AT_STABLE, 'torch', 1);
    // What came back stays on the list, crossed off, while anything is out.
    expect(piles[0]!.items).toHaveLength(2);
    expect(out(piles)).toEqual(['1 rope']);
    expect(withPileTaken(piles, AT_STABLE, 'rope', 1)).toEqual([]);
  });

  it('crosses coins off by the coin, not by the name', () => {
    const piles = withDeath([], STABLE, CARRIED, 100);
    const some = withPileCoins(piles, AT_STABLE, 'gold', 50);
    expect(out(some)).toContain('5 gold crowns');
    expect(out(withPileCoins(some, AT_STABLE, 'gold', 80))).not.toContain('5 gold crowns');
    expect(withPileCoins(piles, AT_STABLE, 'silver', 3)).toBe(piles);
    expect(withPileTaken(piles, AT_STABLE, 'gold crowns', 1)).toBe(piles);
  });

  /* The same torch taken off a kill on the way back is another torch. */
  it('crosses nothing off outside the pile’s room and its reach', () => {
    const piles = withDeath([], STABLE, carried(['torch']), 100);
    expect(withPileTaken(piles, AT_GATE, 'torch', 1)).toBe(piles);
    expect(withPileTaken(piles, BESIDE, 'torch', 1)).toBe(piles);
    expect(withPileTaken(piles, null, 'torch', 1)).toBe(piles);
    expect(withPileTaken(piles, AT_STABLE, 'waterskin', 1)).toBe(piles);

    const swept = withReach(piles, 100, [AT_STABLE, BESIDE]);
    expect(pileReaches(swept[0]!, BESIDE)).toBe(true);
    expect(pileReaches(swept[0]!, AT_GATE)).toBe(false);
    expect(withPileTaken(swept, BESIDE, 'torch', 1)).toEqual([]);
    // Swept once: a later sweep does not move it.
    expect(withReach(swept, 100, [])).toBe(swept);
  });

  it('takes from the list in whose reach the room is', () => {
    const two = withDeath(
      withDeath([], STABLE, carried(['torch']), 100),
      GATE,
      carried(['torch', 'rope']),
      200
    );
    const taken = withPileTaken(two, AT_GATE, 'torch', 1);
    expect(out(taken, 0)).toEqual(['1 torch']);
    expect(out(taken, 1)).toEqual(['1 rope']);
  });
});

describe('the pick-up and the forgetting', () => {
  it('stamps the pick-up once, and forgets by it', () => {
    const died = withDeath([], STABLE, carried(['torch']), 100);
    expect(forgettable(died[0]!, 10_000_000, 1000)).toBe(false);
    const stamped = withAcquired(died, 100, 5000);
    expect(stamped[0]!.acquiredAt).toBe(5000);
    expect(withAcquired(stamped, 100, 9000)).toBe(stamped);
    expect(forgettable(stamped[0]!, 5999, 1000)).toBe(false);
    expect(forgettable(stamped[0]!, 6000, 1000)).toBe(true);
    expect(withoutPile(stamped, 100)).toEqual([]);
    expect(withoutPile(stamped, 7)).toBe(stamped);
  });
});

describe('isDeathPile', () => {
  it('reads back what it wrote and refuses a broken record', () => {
    const pile = withReach(withDeath([], STABLE, CARRIED, 100), 100, [BESIDE])[0]!;
    expect(isDeathPile(JSON.parse(JSON.stringify(pile)))).toBe(true);
    expect(isDeathPile({ ...pile, items: [{ name: 'torch', count: 1, left: 2 }] })).toBe(false);
    expect(isDeathPile({ ...pile, items: [{ name: 'x', count: 1, left: 1, coin: 'tin' }] })).toBe(
      false
    );
    expect(isDeathPile({ ...pile, map: null })).toBe(false);
    expect(isDeathPile({ ...pile, acquiredAt: 'yesterday' })).toBe(false);
    expect(isDeathPile({ ...pile, reach: undefined })).toBe(false);
  });
});
