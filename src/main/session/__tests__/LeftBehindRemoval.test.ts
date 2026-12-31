import { describe, expect, it } from 'vitest';

import { LeftBehindRemoval } from '../LeftBehindRemoval';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { owed, withDeath } from '../../../shared/deathPile';
import { withHeld } from '../../../shared/heldLoot';
import { heldKey, pileKey, type LeftBehind } from '../../../shared/leftBehind';
import { stashKey, withHidden, type StashPlace } from '../../../shared/stash';

const STORE: StashPlace = { map: 1, room: 334, name: 'General Store' };
const TRAIL = { map: 17, number: 169, name: 'Forest Trail' };
const DEATH = 50;

function desk(held: Partial<LeftBehind>) {
  let state: CharacterState = { ...EMPTY_CHARACTER, ...held };
  const said: string[] = [];
  let published = 0;
  const removal = new LeftBehindRemoval({
    tracker: {
      get current() {
        return state;
      },
      amendLeftBehind: (change) => {
        state = { ...state, ...change(state) };
        return true;
      }
    },
    publish: () => void (published += 1),
    notice: (message) => void said.push(message)
  });
  return {
    removal,
    said,
    state: () => state,
    amend: (over: Partial<LeftBehind>) => void (state = { ...state, ...over }),
    published: () => published
  };
}

const hidden = () =>
  withHidden(withHidden([], STORE, 'rope and grapple', 3, 10), STORE, 'torch', 1, 11);
const piles = () =>
  withDeath(
    [],
    TRAIL,
    { names: ['torch', 'black potion'], coins: { ...EMPTY_CHARACTER.inventory.coins, gold: 13 } },
    DEATH
  );

describe('taking something off the Left Behind list', () => {
  it('takes one hidden item off, records it, and puts it back', () => {
    const at = desk({ stash: hidden() });
    expect(at.removal.remove(stashKey(STORE), 'rope and grapple')).toBeNull();
    expect(at.state().stash.map(({ item }) => item)).toEqual(['torch']);
    expect(at.said[0]).toContain('3 rope and grapple');
    expect(at.published()).toBe(1);
    // Another window's undo names what it took off, which was not this.
    expect(at.removal.undo(stashKey(STORE), 'torch')).not.toBeNull();
    expect(at.removal.undo(stashKey(STORE), 'rope and grapple')).toBeNull();
    expect(at.state().stash).toEqual(expect.arrayContaining([...hidden()]));
    expect(at.state().stash).toHaveLength(2);
  });

  it('puts a room back beside what was hidden there since', () => {
    const at = desk({ stash: hidden() });
    expect(at.removal.remove(stashKey(STORE), null)).toBeNull();
    expect(at.state().stash).toEqual([]);
    at.amend({ stash: withHidden([], STORE, 'torch', 2, 99) });
    expect(at.removal.undo(stashKey(STORE), null)).toBeNull();
    expect(at.state().stash.find(({ item }) => item === 'torch')).toMatchObject({
      count: 3,
      at: 99
    });
  });

  it('takes a room the client could not place off, which no pick-up does', () => {
    const lost: StashPlace = { map: null, room: null, name: 'Shop Silver House Room' };
    const at = desk({ stash: withHidden(hidden(), lost, 'orc-head', 26, 1) });
    expect(at.removal.remove(stashKey(lost), null)).toBeNull();
    expect(at.state().stash).toEqual(hidden());
  });

  it('takes one item off a death pile, and the pile back whole after its last', () => {
    const at = desk({ deathPiles: piles() });
    expect(at.removal.remove(pileKey(DEATH), 'torch')).toBeNull();
    const [pile] = at.state().deathPiles;
    expect(pile && owed(pile).map(({ name }) => name)).toEqual(['black potion', 'gold crowns']);
    expect(at.removal.undo(pileKey(DEATH), 'torch')).toBeNull();
    expect(at.state().deathPiles[0]?.items).toHaveLength(3);
    expect(at.removal.remove(pileKey(DEATH), null)).toBeNull();
    expect(at.state().deathPiles).toEqual([]);
    expect(at.removal.undo(pileKey(DEATH), null)).toBeNull();
    expect(at.state().deathPiles[0]?.items).toHaveLength(3);
  });

  it('says why where there is nothing to take off or put back, and writes nothing', () => {
    const at = desk({ stash: hidden() });
    expect(at.removal.remove(stashKey(STORE), 'katana')).not.toBeNull();
    expect(at.removal.undo(stashKey(STORE), null)).not.toBeNull();
    expect(at.published()).toBe(0);
    expect(at.said).toHaveLength(2);
    // Another character's list may be next, so a reset ends the undo.
    expect(at.removal.remove(stashKey(STORE), null)).toBeNull();
    at.removal.reset();
    expect(at.removal.undo(stashKey(STORE), null)).not.toBeNull();
    expect(at.state().stash).toEqual([]);
  });

  it('puts back what is carried for another player whole, with what was not picked up', () => {
    const had = [
      { name: 'silver ring', count: 1 },
      { name: 'glass key', count: 1 }
    ];
    const heldLoot = withHeld([], 'Rayzor', [had[0]!], 5, { key: 'death:1', had });
    const at = desk({ heldLoot });
    expect(at.removal.remove(heldKey('Rayzor'), 'silver ring')).toBeNull();
    expect(at.state().heldLoot).toEqual([]);
    expect(at.said[0]).toContain('silver ring');
    expect(at.removal.undo(heldKey('Rayzor'), 'silver ring')).toBeNull();
    expect(at.state().heldLoot).toEqual(heldLoot);
  });
});
