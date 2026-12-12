import { beforeEach, describe, expect, it } from 'vitest';

import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { WorldItem } from '../../../shared/world';
import type { Intent } from '../CommandQueue';
import { ItemCharges } from '../ItemCharges';

// gmud.zip's cloak of faith (3 uses, 3 back each new day, kept) and bone necklace (10, 5 back).
const ITEMS: Record<string, WorldItem> = {
  'cloak of faith': {
    id: 1,
    name: 'cloak of faith',
    uses: 3,
    retains: true,
    abilities: [[121, 3]]
  },
  'bone necklace': { id: 2, name: 'bone necklace', uses: 10, retains: true, abilities: [[121, 5]] },
  // Paradigm's token (5 uses, kept at none, lands in a room) and a potion destroyed at none.
  'token of silvermere': {
    id: 3,
    name: 'token of Silvermere',
    uses: 5,
    retains: true,
    lands: '1/9'
  },
  'potion of levitation': { id: 4, name: 'potion of levitation', uses: 1, lands: '9/1' }
};

let seq = 0;
function block(type: BlockType, groups: Record<string, string> = {}): Block {
  seq += 1;
  return {
    seq,
    at: 0,
    type,
    domain: domainOf(type),
    groups,
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

let queued: Intent[];
let charges: ItemCharges;
/** `automation.asks.itemUses`, as the session's settings say it. */
let itemUses: boolean;
/** `automation.asks.itemUsesMinutes`, and the clock it is read against. */
let itemUsesMinutes: number;
let now: number;

/** A character carrying `names`, as a pack listing leaves the state. */
function carrying(names: string[], inCombat = false): CharacterState {
  const items = names.map((name) => ({ name })) as CharacterState['inventory']['items'];
  return { ...EMPTY_CHARACTER, inCombat, inventory: { ...EMPTY_CHARACTER.inventory, items } };
}

beforeEach(() => {
  queued = [];
  itemUses = true;
  itemUsesMinutes = 180;
  now = 1_000_000;
  charges = new ItemCharges(
    {
      enqueue: (intent) => {
        queued.push(intent);
        return true;
      }
    },
    () => ({ itemsNamed: (names) => Object.fromEntries(names.map((name) => [name, ITEMS[name]])) }),
    () => ({ asks: { itemUses, itemUsesMinutes } }),
    () => now
  );
});

/** The queue sending what was proposed, in order. */
const sendAll = (): void => {
  for (const intent of queued.splice(0)) intent.onSent?.();
};

describe('the uses left on a charged item', () => {
  it('takes a Uses remaining line only for a look it sent', () => {
    charges.onBlock(block('item-uses-left', { uses: '2' }));
    expect(charges.usesLeft('cloak of faith')).toBeNull();
    // The positive control: the same line after a look went out.
    charges.look('cloak of faith', { reason: 'test' });
    sendAll();
    charges.onBlock(block('item-uses-left', { uses: '2' }));
    expect(charges.usesLeft('cloak of faith')).toBe(2);
  });

  it('pairs answers with looks in the order they went, each told its own', () => {
    const heard: string[] = [];
    charges.look('cloak of faith', { reason: 'test' }, (uses) => heard.push(`cloak ${uses}`));
    charges.look('bone necklace', { reason: 'test' }, (uses) => heard.push(`necklace ${uses}`));
    expect(queued.map((intent) => intent.command)).toEqual([
      'look cloak of faith',
      'look bone necklace'
    ]);
    sendAll();
    charges.onBlock(block('item-uses-left', { uses: '1' }));
    charges.onBlock(block('item-uses-left', { uses: '7' }));
    expect(heard).toEqual(['cloak 1', 'necklace 7']);
    expect(charges.usesLeft('bone necklace')).toBe(7);
  });

  it('drops a look at an item no longer carried, so the next answer is its own', () => {
    charges.look('cloak of faith', { reason: 'test' });
    charges.look('bone necklace', { reason: 'test' });
    sendAll();
    charges.onBlock(block('target-missing', { target: 'cloak of faith' }));
    charges.onBlock(block('item-uses-left', { uses: '4' }));
    expect(charges.usesLeft('bone necklace')).toBe(4);
    expect(charges.usesLeft('cloak of faith')).toBeNull();
  });

  it('counts a landed use down, and none left on the server saying so', () => {
    charges.look('cloak of faith (Back)', { reason: 'test' });
    sendAll();
    charges.onBlock(block('item-uses-left', { uses: '2' }));
    charges.used('cloak of faith');
    expect(charges.usesLeft('cloak of faith')).toBe(1);
    charges.onBlock(block('item-used-up', { item: 'cloak of faith' }));
    expect(charges.usesLeft('cloak of faith')).toBe(0);
  });

  it('refills at the new day by the realm’s Recharge', () => {
    charges.onBlock(block('item-used-up', { item: 'cloak of faith' }));
    charges.look('bone necklace', { reason: 'test' });
    sendAll();
    charges.onBlock(block('item-uses-left', { uses: '1' }));
    charges.onBlock(block('realm-cleanup'));
    expect(charges.usesLeft('cloak of faith')).toBe(3);
    expect(charges.usesLeft('bone necklace')).toBe(6);
  });

  it('looks once a session while the count is unknown', () => {
    charges.lookOnce('cloak of faith', 'test');
    charges.lookOnce('cloak of faith', 'test');
    expect(queued).toHaveLength(1);
    charges.reset();
    charges.lookOnce('cloak of faith', 'test');
    expect(queued).toHaveLength(2);
  });

  it('looks at a carried token on a pack listing, and again once the look is three hours old', () => {
    const pack = carrying(['token of Silvermere', 'cloak of faith', 'potion of levitation']);
    charges.onListing(pack);
    // Only the item kept at none whose use lands in a room: the cloak blesses, the potion is destroyed.
    expect(queued.map((intent) => intent.command)).toEqual(['look token of Silvermere']);
    sendAll();
    charges.onBlock(block('item-uses-left', { uses: '0' }));
    expect(charges.spent()).toEqual(['token of silvermere']);
    now += 179 * 60_000;
    charges.onListing(pack);
    expect(queued).toEqual([]);
    now += 60_000;
    charges.onListing(pack);
    expect(queued.map((intent) => intent.command)).toEqual(['look token of Silvermere']);
  });

  it('offers the look again at the next listing when the queue did not send it', () => {
    const pack = carrying(['token of Silvermere']);
    charges.onListing(pack);
    queued = [];
    charges.onListing(pack);
    expect(queued).toHaveLength(1);
    sendAll();
    charges.onListing(pack);
    expect(queued).toEqual([]);
  });

  it('looks at no token during a fight, with the setting off, or again at 0 minutes', () => {
    const pack = carrying(['token of Silvermere']);
    charges.onListing(carrying(['token of Silvermere'], true));
    itemUses = false;
    charges.onListing(pack);
    expect(queued).toEqual([]);
    // The positive control: the same pack out of the fight, the setting on.
    itemUses = true;
    itemUsesMinutes = 0;
    charges.onListing(pack);
    expect(queued).toHaveLength(1);
    sendAll();
    now += 24 * 60 * 60_000;
    charges.onListing(pack);
    expect(queued).toEqual([]);
  });

  it('counts a use a walk sent down, and looks again at the next listing', () => {
    const pack = carrying(['token of Silvermere']);
    charges.onListing(pack);
    sendAll();
    charges.onBlock(block('item-uses-left', { uses: '1' }));
    expect(charges.spent()).toEqual([]);
    charges.stepping('n');
    expect(charges.usesLeft('token of Silvermere')).toBe(1);
    charges.stepping('use token of Silvermere');
    expect(charges.spent()).toEqual(['token of silvermere']);
    charges.onListing(pack);
    expect(queued.map((intent) => intent.command)).toEqual(['look token of Silvermere']);
  });

  it('forgets a count when a copy comes or goes, and looks again', () => {
    const one = carrying(['token of Silvermere']);
    charges.onListing(one);
    sendAll();
    charges.onBlock(block('item-uses-left', { uses: '0' }));
    // The positive control: the same pack listed again keeps the count and asks nothing.
    charges.onListing(one);
    expect(charges.spent()).toEqual(['token of silvermere']);
    expect(queued).toEqual([]);
    // A second token bought: the 0 was one copy's.
    charges.onListing(carrying(['token of Silvermere', 'token of Silvermere']));
    expect(charges.spent()).toEqual([]);
    expect(queued.map((intent) => intent.command)).toEqual(['look token of Silvermere']);
  });

  it('looks at nothing while Look at Charged Items is off', () => {
    itemUses = false;
    charges.lookOnce('cloak of faith', 'test');
    expect(queued).toEqual([]);
    // The positive control: the same unknown count, the setting on.
    itemUses = true;
    charges.lookOnce('cloak of faith', 'test');
    expect(queued.map((intent) => intent.command)).toEqual(['look cloak of faith']);
  });
});
