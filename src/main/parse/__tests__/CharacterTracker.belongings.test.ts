/**
 * CharacterTracker: what is carried, worn, banked, bought, sold and found.
 * Helpers and hooks: `CharacterTracker.harness.ts`.
 */
import { coinReader, type CoinNames } from '../../../shared/coins';
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../../world/WorldGraph';
import { CharacterTracker } from '../CharacterTracker';
import { Belongings } from '../../session/Belongings';
import { Classifier } from '../Classifier';
import { partyMember } from '../../../shared/character';
import { learnSlot, NO_LORE, type MobLore, type SlotLoreEntry } from '../../../shared/lore';
import type { Discovery } from '../../../shared/memory';
import { NO_BELONGINGS } from '../../../shared/belongings';
import { play, realm } from './CharacterTracker.harness';

/*
 * What is carried, and what is on the floor, between `i` commands.
 *
 * The server volunteers both, so keeping them true costs nothing — the same
 * reasoning as the realm roster and the room's occupants, and the same rule:
 * a listing is authoritative and replaces what is here.
 */
describe('what is carried, between listings', () => {
  const feeder = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    return { tracker, feed };
  };

  /** The carried names, which is what most of these assertions are about. */
  const held = (tracker: CharacterTracker): string[] =>
    tracker.current.inventory.items.map((item) => item.name);

  const carrying = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const made = feeder();
    made.feed('[HP=33]:');
    made.feed('You are carrying a torch, a rusty dagger.');
    made.feed('You have no keys.');
    made.feed('Wealth: 40 copper farthings');
    // The batch closes on a status line, exactly as it does on the wire.
    made.feed('[HP=33]:');
    return made;
  };

  it('adds something this character picked up', () => {
    const { tracker, feed } = carrying();
    feed('You took a healing potion.');
    expect(held(tracker)).toContain('a healing potion');
  });

  it('removes something it dropped', () => {
    const { tracker, feed } = carrying();
    feed('You dropped a torch.');
    expect(held(tracker).some((i) => /torch/.test(i))).toBe(false);
  });

  /* Something another player gave (`GiveCommand.cs`; orohost wire, 2026-10-09). */
  it('adds what another player gave and removes what it gave away', () => {
    const { tracker, feed } = carrying();
    feed('Killa gives you red iron axe.');
    expect(held(tracker)).toContain('red iron axe');
    feed('Killa gives you 2 padded gloves.');
    expect(held(tracker).filter((name) => name === 'padded gloves')).toHaveLength(2);
    feed('You give a torch to Killa.');
    expect(held(tracker).some((i) => /torch/.test(i))).toBe(false);
    // A look from a named monster is not an item.
    const before = held(tracker).length;
    feed('Grimjaw gives you a stern look.');
    expect(held(tracker)).toHaveLength(before);
  });

  it('moves the purse by coins handed over either way', () => {
    const { tracker, feed } = carrying();
    feed('Killa gives you 3 silver nobles');
    expect(tracker.current.inventory.coins.silver).toBe(3);
    expect(tracker.current.inventory.wealth).toBe(70);
    feed('You give 2 silver nobles to Killa');
    expect(tracker.current.inventory.coins.silver).toBe(1);
    expect(tracker.current.inventory.wealth).toBe(50);
    // More than were counted: the count was stale, so it is unknown.
    feed('You give 5 silver nobles to Killa');
    expect(tracker.current.inventory.coins.silver).toBeNull();
    expect(tracker.current.inventory.wealth).toBeNull();
    expect(tracker.current.inventory.items.map((i) => i.name)).not.toContain('silver nobles');
  });

  /*
   * `player-gets` covers two different sentences and the `player` capture is
   * what separates them. Getting it backwards would put another player's loot
   * in this character's pack.
   */
  it('does not put somebody else’s loot in this character’s pack', () => {
    const { tracker, feed } = carrying();
    const before = tracker.current.inventory.items.length;
    feed('Grimjaw picks up a healing potion.');
    expect(tracker.current.inventory.items).toHaveLength(before);
  });

  it('tracks what is on the floor as well', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Guild Street');
    feed('You notice a torch here.');
    feed('Obvious exits: north');
    expect(tracker.current.room.items.map((i) => i.name)).toContain('a torch');

    feed('Grimjaw drops a shield.');
    expect(tracker.current.room.items.map((i) => i.name)).toContain('a shield');
    feed('Grimjaw picks up a shield.');
    expect(tracker.current.room.items.some((i) => /shield/.test(i.name))).toBe(false);
  });

  it('moves an item between the floor and the pack in one step', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Guild Street');
    feed('You notice a torch here.');
    feed('Obvious exits: north');
    feed('You took a torch.');
    expect(held(tracker)).toContain('a torch');
    expect(tracker.current.room.items.some((i) => /torch/.test(i.name))).toBe(false);
  });

  /*
   * Both sources keep their articles in every capture so far, so this passes
   * without normalisation — it is here for the day one of them does not, when
   * the cost would be an item that can be picked up and never put down.
   */
  /* `i` lists keys on their own line, so a dropped key comes off the ring.
     Festus's festus.log, 2026-09-29: `drop 3 black star` with six on it. */
  it('takes a dropped key off the key ring', () => {
    const made = feeder();
    made.feed('[HP=33]:');
    made.feed('You are carrying a torch.');
    made.feed('You have the following keys: golden idol, 6 black star key.');
    made.feed('Wealth: 40 copper farthings');
    made.feed('[HP=33]:');
    made.feed('You dropped 3 black star key.');
    expect(made.tracker.current.inventory.keys).toEqual([
      'golden idol',
      'black star key',
      'black star key',
      'black star key'
    ]);
  });

  // A key picked up since the listing is in the pack, the rest on the ring.
  it('takes what the pack did not give up of a counted drop off the ring', () => {
    const made = feeder();
    made.feed('[HP=33]:');
    made.feed('You are carrying a torch.');
    made.feed('You have the following keys: 3 black star key.');
    made.feed('Wealth: 40 copper farthings');
    made.feed('[HP=33]:');
    made.feed('You took black star key.');
    made.feed('You dropped 3 black star key.');
    expect(held(made.tracker).some((name) => /black star/.test(name))).toBe(false);
    expect(made.tracker.current.inventory.keys).toEqual(['black star key']);
  });

  it('matches an item however the article is spelled', () => {
    const { tracker, feed } = carrying();
    feed('You dropped rusty dagger.');
    expect(held(tracker).some((i) => /dagger/.test(i))).toBe(false);
  });

  /*
   * The one this was reported for. An `i` listing annotates anything worn or
   * wielded with the slot it is in; the sentence reporting it put down does
   * not. Captured verbatim:
   *
   *     [HP=34]:i
   *     You are carrying padded helm (Head), padded vest (Torso), ...
   *     [HP=34]:drop quar
   *     You dropped quarterstaff.
   *
   * The card went on listing the quarterstaff until the next `i` — which is the
   * command the maintained listing exists to make unnecessary.
   */
  it('removes something equipped, whose listing carried the slot it was in', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are carrying padded helm (Head), padded vest (Torso), quarterstaff (Weapon Hand)');
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('Encumbrance: 500/3360 - None [14%]');
    feed('[HP=34]:');
    expect(tracker.current.inventory.items).toHaveLength(3);

    feed('You dropped quarterstaff.');
    feed('You dropped padded vest.');
    expect(held(tracker)).toEqual(['padded helm']);
    // And they are on the floor, where they were dropped.
    expect(tracker.current.room.items.map((i) => i.name)).toEqual(['quarterstaff', 'padded vest']);
  });

  /*
   * The pack holds instances, not names. A second helm picked up while one is
   * worn is a second helm — the server lists both (`padded gloves (Hands), …,
   * padded gloves`, captured live) — and it used to vanish from the card
   * because the name was already there.
   */
  it('adds a second copy of something already held in a slot', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are carrying padded helm (Head)');
    feed('You have no keys.');
    feed('[HP=34]:');
    feed('You took padded helm.');
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded helm', source: 'wire', slot: 'Head', equipped: true, charges: null },
      { name: 'padded helm', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });

  /*
   * The realm has two items whose *name* contains `and`, and the pack listing
   * separates with commas alone — so splitting on ` and ` cut both in half.
   *
   * It matters beyond the card: `rope and grapple` is the item 157 of the
   * shipped realm's exits are gated on, so the router could never see one in a
   * pack that held it. Both sentences below are verbatim from the corpus —
   * `captures/044` for the ring, `captures/119` for the rope on a floor — and
   * across all 218 captures no `You are carrying`, `You notice` or key listing
   * uses ` and ` as a separator.
   */
  it('keeps an item whose own name contains the word and', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed(
      'You are carrying 65 runic coins, black and white serpent ring (Finger), ' +
        'rope and grapple, jeweled main-gauche (Off-Hand)'
    );
    feed('You have no keys.');
    feed('Encumbrance: 500/3360 - None [14%]');
    feed('[HP=34]:');
    expect(held(tracker)).toEqual([
      'black and white serpent ring',
      'rope and grapple',
      'jeweled main-gauche'
    ]);
    // The coins still fold into the purse rather than the pack.
    expect(tracker.current.inventory.coins.runic).toBe(65);
  });

  /*
   * Todo 830: captures/024:260, a realm that calls runic coins dime bags. With
   * the realm's `coins:` stated they are counted as runic; without, they are
   * an item, as they always were.
   */
  it("counts a realm's renamed coin once the realm names it", () => {
    const read = (coins: CoinNames): CharacterTracker => {
      const classifier = new Classifier(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => coinReader(coins)
      );
      const tracker = new CharacterTracker();
      let seq = 0;
      for (const text of [
        '[HP=630]:',
        'You are carrying 4 dime bags, 48 platinum pieces, 30 gold crowns, 5 silver',
        'nobles, white gold ring (Finger)',
        'You have no keys.',
        'Encumbrance: 500/3360 - None [14%]',
        '[HP=630]:'
      ]) {
        seq += 1;
        const { block, batch } = classifier.classify({
          seq,
          at: 1_700_000_000_000 + seq,
          text,
          plain: text,
          terminator: 'newline'
        });
        tracker.apply(block);
        if (batch) tracker.apply(batch, batch.rows);
      }
      return tracker;
    };
    const named = read({ runic: 'dime bag' });
    expect(named.current.inventory.coins.runic).toBe(4);
    expect(held(named)).toEqual(['white gold ring']);
    // The control: the same listing with no names stated counts no runic.
    expect(read({}).current.inventory.coins.runic).not.toBe(4);
  });

  it('keeps one on the floor, and a key with the same shape', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    // `Obvious exits:` is what completes a room; the floor is a draft until it.
    feed('Guild Street');
    feed('You notice 41 gold crowns, 2 rope and grapple, 2 mine pass here.');
    feed('Obvious exits: north');
    /*
     * One entry each, which is the whole of the claim about the split: `2 rope
     * and grapple` is a rope and a count, not `2 rope` and a `grapple`.
     *
     * And the count is on the entry rather than on the front of its name
     * (2026-09-06, todo 01). It was in the name until then, so `rope and
     * grapple` — the item 157 of the shipped realm's exits are gated on —
     * could not be found in the realm's index while two of them lay on the
     * floor, and neither could anything else a room lists more than one of.
     * The floor no longer expands into instances the way the pack does: sixty-
     * six bone keys are one line on a card, not sixty-six rows.
     */
    expect(tracker.current.room.items.map((item) => item.name)).toEqual([
      'rope and grapple',
      'mine pass'
    ]);
    expect(tracker.current.room.items.map((item) => item.count)).toEqual([2, 2]);

    feed('You are carrying rope and grapple');
    feed('You have the following keys: black star key, ancient obsidian key.');
    feed('Encumbrance: 500/3360 - None [14%]');
    feed('[HP=34]:');
    expect(tracker.current.inventory.keys).toEqual(['black star key', 'ancient obsidian key']);
  });

  /*
   * The reported failure, 2026-09-06: a character standing in Crypt, Sealed
   * Tomb with `2 bone key` on its key ring was told the north door needed a
   * bone key. Nothing was wrong with the door or the pack — the count was
   * glued to the front of the name, so the realm's row 177 was never found.
   *
   * The corpus states both spellings of a counted key line, which is why the
   * plural is left on the name here and settled against the realm's index by
   * `WorldGraph.itemIdNamed` instead.
   */
  it('counts the keys, in both spellings the realms use', () => {
    const { tracker, feed } = feeder();
    feed('[HP=148/MA=26]:');
    feed('You are carrying 4 platinum pieces, katana');
    feed('You have the following keys: 2 bone key.');
    feed('Encumbrance: 1844/4128 - Medium [44%]');
    feed('[HP=148/MA=26]:');
    expect(tracker.current.inventory.keys).toEqual(['bone key', 'bone key']);

    // captures/002: the same fact with the realm's own plural on it.
    feed('You are carrying katana');
    feed('You have the following keys:  2 black star keys.');
    feed('Encumbrance: 1844/4128 - Medium [44%]');
    feed('[HP=148/MA=26]:');
    expect(tracker.current.inventory.keys).toEqual(['black star keys', 'black star keys']);
  });

  /*
   * The reported failure, 2026-09-15: a character carrying four keys was shown
   * `Keys: none`, three of the keys as carried items, and the fourth glued to
   * the end of the last real item's name.
   *
   * `InventoryCommand.Execute` builds the whole block into one string and
   * hands it to `SendWordWrap`, so the server's fold falls wherever the width
   * does — including inside the key sentence, before the `.` that ended it.
   * The qualifier demanded that period, so the opening line of a long key list
   * matched nothing, `foldWraps` read it as the carried list's tail, and the
   * keys arrived as items. captures/065:193 and captures/111 both state it.
   */
  it('reads a key list the server folded before its full stop', () => {
    const { tracker, feed } = feeder();
    feed('[HP=709]:');
    feed('You are carrying 12 platinum pieces, sunstone wristband (Wrist),');
    feed('rope and grapple, magma amulet, vorpal sword, severed head of Irikani');
    feed('You have the following keys: golden idol, rusty iron key, black serpent key,');
    feed('ancient obsidian key, black star key.');
    feed('Wealth: 120000 copper farthings');
    // The capture's own spelling of the terminator, which is the other half.
    feed('Encumberance: 3304/4800 - Heavy');
    feed('[HP=709]:');

    expect(tracker.current.inventory.keys).toEqual([
      'golden idol',
      'rusty iron key',
      'black serpent key',
      'ancient obsidian key',
      'black star key'
    ]);
    // None of them reached the pack, and nothing was glued to the last item.
    // The coins stay out of it, as they do in every listing.
    expect(held(tracker)).toEqual([
      'sunstone wristband',
      'rope and grapple',
      'magma amulet',
      'vorpal sword',
      'severed head of Irikani'
    ]);
    expect(tracker.current.inventory.coins.platinum).toBe(12);
    expect(tracker.current.inventory.encumbrance).toBe(3304);
  });

  /*
   * The other half of `opens`: the qualifier still ends at the key list's own
   * full stop, because that terminator is what confines a field the table
   * failed to claim. Widening it to match the opening line as well — one
   * pattern doing both jobs — put the stray line on the end of the last key,
   * which is the failure `parseKeyEntries` exists to prevent: a key the realm
   * cannot be asked about is a door the character holds the key to and cannot
   * open. `Wealth:` names its denomination, so a realm that renamed one is the
   * way in.
   */
  it('confines a field the table failed to claim, rather than gluing it to a key', () => {
    const { tracker, feed } = feeder();
    feed('[HP=709]:');
    feed('You are carrying rope and grapple');
    feed('You have the following keys: golden idol, black star key.');
    feed('Wealth: 500 bronze bits');
    feed('Encumbrance: 100/4800 - None [2%]');
    feed('[HP=709]:');
    expect(tracker.current.inventory.keys).toEqual(['golden idol', 'black star key']);
  });

  /*
   * The other half of moving the count off the name: the broadcasts maintain
   * the floor, and with the name now matching a counted entry a bare filter
   * would have one `get` erase the sixty-five keys the server still prints.
   */
  it('takes one off a counted pile rather than the pile', () => {
    const { tracker, feed } = feeder();
    feed('[HP=148]:');
    feed('Crypt, Sealed Tomb');
    feed('You notice 66 bone key, iron ring here.');
    feed('Obvious exits: north, south');
    feed('You took bone key.');
    expect(tracker.current.room.items.map((item) => [item.name, item.count])).toEqual([
      ['bone key', 65],
      ['iron ring', undefined]
    ]);

    // The count the sentence states, and the entry goes when the pile does.
    feed('You took 65 bone key.');
    expect(tracker.current.room.items.map((item) => item.name)).toEqual(['iron ring']);

    // An uncounted entry is one, and goes as it always did.
    feed('You took iron ring.');
    expect(tracker.current.room.items).toEqual([]);
  });

  /* And a drop onto a floor that already lists the name raises the count. */
  it('adds to a pile already lying here rather than doing nothing', () => {
    const { tracker, feed } = feeder();
    feed('[HP=148]:');
    feed('Crypt, Sealed Tomb');
    feed('You notice 2 amethyst ring here.');
    feed('Obvious exits: north');
    feed('You dropped amethyst ring.');
    expect(tracker.current.room.items.map((item) => [item.name, item.count])).toEqual([
      ['amethyst ring', 3]
    ]);
  });

  it('lists the same thing twice when the character has two', () => {
    const { tracker, feed } = carrying();
    feed('You took a torch.');
    expect(held(tracker).filter((i) => /torch/.test(i))).toHaveLength(2);
  });

  /*
   * The capture of 2026-08-26: two pairs of gloves, one worn, one spare.
   *
   *     You are carrying padded helm (Head), padded gloves (Hands), padded pants
   *     (Legs), padded boots (Feet), quarterstaff (Weapon Hand), padded gloves
   *     [HP=34]:hid glov
   *     You hid padded gloves.
   *     [HP=34]:i
   *     You are carrying padded helm (Head), padded gloves (Hands), …
   */
  const twoPairs = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const made = feeder();
    made.feed('[HP=34]:');
    made.feed('You are carrying padded helm (Head), padded gloves (Hands), padded pants');
    made.feed('(Legs), padded boots (Feet), quarterstaff (Weapon Hand), padded gloves');
    made.feed('You have no keys.');
    made.feed('Wealth: 0 copper farthings');
    made.feed('Encumbrance: 300/3360 - None [8%]');
    made.feed('[HP=34]:');
    return made;
  };

  const gloves = (tracker: CharacterTracker) =>
    tracker.current.inventory.items.filter((item) => item.name === 'padded gloves');

  it('lists two of a thing as two rows', () => {
    const { tracker } = twoPairs();
    expect(gloves(tracker)).toEqual([
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null },
      { name: 'padded gloves', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });

  it('hides one instance out of the pack, and onto no floor', () => {
    const { tracker, feed } = twoPairs();
    feed('You hid padded gloves.');
    expect(gloves(tracker)).toEqual([
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null }
    ]);
    // Hidden is exactly what `You notice` does not show.
    expect(tracker.current.room.items).toEqual([]);
  });

  it('drops the spare before the worn one', () => {
    // The server's own order: `drop gloves` with one pair on and one in the
    // pack drops the pack's. Removing by name took both; removing in listing
    // order took the worn pair.
    const { tracker, feed } = twoPairs();
    feed('You dropped padded gloves.');
    expect(gloves(tracker)).toEqual([
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null }
    ]);
    expect(tracker.current.room.items.map((i) => i.name)).toEqual(['padded gloves']);
  });

  it('drops as many as the server counted', () => {
    const { tracker, feed } = twoPairs();
    feed('You dropped 2 padded gloves.');
    expect(gloves(tracker)).toEqual([]);
    expect(held(tracker)).toEqual(['padded helm', 'padded pants', 'padded boots', 'quarterstaff']);
  });

  it('takes as many as the server counted', () => {
    const { tracker, feed } = twoPairs();
    feed('You dropped 2 padded gloves.');
    feed('You took 2 padded gloves.');
    expect(gloves(tracker)).toHaveLength(2);
  });

  it('changes nothing on a refused drop', () => {
    const { tracker, feed } = twoPairs();
    feed("You don't have 3 gloves to drop!");
    expect(gloves(tracker)).toHaveLength(2);
  });

  it('wears one spare rather than every row of the name', () => {
    const { tracker, feed } = twoPairs();
    feed('You have removed padded gloves.');
    expect(gloves(tracker).map((item) => item.equipped)).toEqual([false, false]);
    feed('You are now wearing padded gloves.');
    expect(gloves(tracker).map((item) => item.equipped)).toEqual([true, false]);
  });

  it('buys a second one as a second row', () => {
    const { tracker, feed } = twoPairs();
    feed('You just bought padded gloves for 0 copper farthings.');
    expect(gloves(tracker)).toHaveLength(3);
  });

  /* The replay across a listing counts too: a listing that predates a
     counted drop must lose that many. */
  it('replays a counted change that landed inside a listing', () => {
    const { tracker, feed } = twoPairs();
    feed('[HP=34]:');
    feed('You are carrying padded helm (Head), padded gloves (Hands), padded pants');
    feed('(Legs), padded boots (Feet), quarterstaff (Weapon Hand), padded gloves');
    feed('You dropped 2 padded gloves.');
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('[HP=34]:');
    expect(gloves(tracker)).toEqual([]);
  });

  /* A listing replaces it outright, which is what makes the approximation safe. */
  it('is overruled by the next listing', () => {
    const { tracker, feed } = carrying();
    feed('You took a healing potion.');
    feed('You are carrying a shield.');
    feed('You have no keys.');
    feed('Wealth: 40 copper farthings');
    feed('[HP=33]:');
    expect(held(tracker)).toEqual(['a shield']);
  });
});

/*
 * And which realm rows those names are, which is the question a keyed door, a
 * room's hazard, what the things standing here answer to and the quest book's
 * ticks all ask. One join, made where the state is committed, so no two of
 * them can disagree about whether the key is already in hand.
 */
describe.runIf(realm !== null && realm.size > 0)('the pack, as realm rows', () => {
  const feeder = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker(realm ?? undefined);
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    return { tracker, feed };
  };

  it('names the row for each thing a listing states, from both halves of it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=208/MA=30]:');
    feed('You are carrying acid gland, cave roots');
    feed('You have the following keys: bone key.');
    feed('Wealth: 0 copper farthings');
    feed('[HP=208/MA=30]:');
    // 966 and 995 are what PhoenixQuest's sixth step asks for; 177 is the key.
    expect(tracker.current.inventory.rows).toEqual([966, 995, 177]);
    expect(tracker.current.inventory.listedAt).not.toBeNull();
  });

  /*
   * From the sentence that announced it rather than from the next `i`, which
   * on an ordinary configuration is not sent again all session: the broadcasts
   * maintain the listing, and the rows have to be maintained with it or the
   * quest book ticks a thing the player picked up an hour ago.
   */
  it('counts a thing picked up from the sentence that announced it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=208/MA=30]:');
    feed('You are carrying cave roots');
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('[HP=208/MA=30]:');
    expect(tracker.current.inventory.rows).toEqual([995]);
    feed('You took acid gland.');
    expect(tracker.current.inventory.rows).toEqual([995, 966]);
    feed('You dropped acid gland.');
    expect(tracker.current.inventory.rows).toEqual([995]);
  });

  /* An empty pack and a pack nobody has read are the same list and different
     facts; `listedAt` is the one that tells them apart. */
  it('states rows before any listing and still says nobody has looked', () => {
    const { tracker, feed } = feeder();
    feed('[HP=208/MA=30]:');
    feed('You took acid gland.');
    expect(tracker.current.inventory.rows).toEqual([966]);
    expect(tracker.current.inventory.listedAt).toBeNull();
  });

  /* The refusal the whole join is built on: a name several rows share says
     which *kind* of thing is carried, never which row. */
  it('says nothing about a name the realm places more than once', () => {
    const shared = realm!.packRows([{ name: 'iron key' }]).rows;
    expect(shared).toEqual([]);
  });
});

/* A bare encumbrance line arrives on its own, not only inside an `i` listing. */
describe('how much is being carried', () => {
  it('reads a line that arrives on its own', () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    for (const text of ['[HP=33]:', 'Encumbrance: 120/2400 - Light [5%]']) {
      seq += 1;
      const { block } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
    }
    expect(tracker.current.inventory.encumbrance).toBe(120);
    expect(tracker.current.inventory.encumbranceMax).toBe(2400);
  });
});

/*
 * The shop half of the realm memory.
 *
 * Answerable *without* a capture of the `list` output, which is what had
 * blocked it: the buying sentence is already parsed, the room already resolves,
 * and the realm data already says which shop the room holds and what it stocks.
 */
describe('learning what a shop stocks that the realm data does not', () => {
  const MARKET = { m: 1, r: 20, n: 'Market Square', x: {}, s: 4 };
  /** A room whose shop the realm data has no stock for. */
  const BACKSTREET = { m: 1, r: 21, n: 'Backstreet Stall', x: {}, s: 9 };
  const PLAIN = { m: 1, r: 22, n: 'Empty Lot', x: {} };

  function shopWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-shopmem-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 4,
      source: 'test',
      rooms: 3,
      generatedAt: 'x',
      items: [{ id: 12, n: 'lantern' }],
      shops: [{ id: 4, n: 'General Store', items: [12] }]
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [header, JSON.stringify(MARKET), JSON.stringify(BACKSTREET), JSON.stringify(PLAIN)].join(
          '\n'
        ) + '\n'
      )
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  function shopper(): { found: Discovery[]; feed: (lines: string[]) => void } {
    const classifier = new Classifier();
    const found: Discovery[] = [];
    const tracker = new CharacterTracker(shopWorld(), undefined, (d) => found.push(d));
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const { block, batch } = classifier.classify({
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        });
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };
    feed(['[HP=100]: ']);
    return { found, feed };
  }

  const IN_MARKET = ['Location:            1,20', 'Market Square', 'Obvious exits: north'];

  it('says nothing when the shop is selling what the realm says it sells', () => {
    const { found, feed } = shopper();
    feed([...IN_MARKET, 'You just bought lantern for 4 copper farthings.']);
    expect(found).toEqual([]);
  });

  it('writes down something the realm data does not list the shop as stocking', () => {
    const { found, feed } = shopper();
    feed([...IN_MARKET, 'You just bought brass lantern for 9 copper farthings.']);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      reason: 'unknown-stock',
      from: '1/20',
      fromName: 'General Store',
      name: 'brass lantern',
      to: null
    });
  });

  /*
   * No stock recorded is not "stocks nothing": it is a shop the realm data
   * cannot speak for, and every purchase there would otherwise be a finding.
   */
  it('says nothing in a shop the realm data has no stock for', () => {
    const { found, feed } = shopper();
    feed([
      'Location:            1,21',
      'Backstreet Stall',
      'Obvious exits: north',
      'You just bought anything at all for 1 copper farthings.'
    ]);
    expect(found).toEqual([]);
  });

  it('says nothing in a room that is not a shop', () => {
    const { found, feed } = shopper();
    feed([
      'Location:            1,22',
      'Empty Lot',
      'Obvious exits: north',
      'You just bought a rumour for 1 copper farthings.'
    ]);
    expect(found).toEqual([]);
  });

  /* Compared the way items are compared everywhere else, so an article cannot
     make a listed item look unlisted. */
  it('matches the listing however the article is spelled', () => {
    const { found, feed } = shopper();
    feed([...IN_MARKET, 'You just bought a lantern for 4 copper farthings.']);
    expect(found).toEqual([]);
  });
});

/*
 * A shop trip, and what the pack looks like afterwards.
 *
 * Captured from the live realm, where a starter shop sells and buys back for
 * nothing:
 *
 *     [HP=34]:bu quar
 *     You just bought quarterstaff for 0 copper farthings.
 *     [HP=34]:sell qua
 *     You sold quarterstaff for 0 copper farthings.
 */
describe('buying and selling move an item without asking again', () => {
  const feeder = () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    return { tracker, feed };
  };

  it('adds what was bought', () => {
    const { tracker, feed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    expect(tracker.current.inventory.items.map((i) => i.name)).toContain('quarterstaff');
  });

  it('removes what was sold', () => {
    const { tracker, feed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    feed('You sold quarterstaff for 0 copper farthings.');
    expect(tracker.current.inventory.items).toEqual([]);
  });

  /*
   * The shop has it, not the floor. Putting it in the room's list would show an
   * item in the room that nobody in the room can pick up — which is the
   * difference between selling and dropping.
   */
  it('does not leave what was sold lying on the floor', () => {
    const { tracker, feed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    feed('You sold quarterstaff for 0 copper farthings.');
    expect(tracker.current.room.items).toEqual([]);
  });

  it('sells something the listing wrote with its slot', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are carrying quarterstaff (Weapon Hand)');
    feed('You have no keys.');
    feed('[HP=34]:');
    feed('You sold quarterstaff for 0 copper farthings.');
    expect(tracker.current.inventory.items).toEqual([]);
  });
});

/*
 * Banking: the vault states what it holds, and a round trip moves both figures.
 *
 * Captured live at the Bank of Godfrey (2026-08-29 and 2026-08-30):
 *
 *     [HP=334/KAI=27]:deposit 102351
 *     You deposit 102351 copper farthings.
 *     [HP=334/KAI=27]:bank
 *     Your balance at Bank of Godfrey is:
 *     On deposit: 310335 copper farthings [3,103.35 gold crowns]
 *     [HP=334/KAI=27]:You withdrew 20000 copper farthings.
 *
 * The last of those is one framed line carrying two facts — the server put no
 * repaint between the prompt and the sentence — which is why the feeder below
 * applies the classifier's `tail` as well as its block.
 *
 * And the same record on MajorMUD (captures/007:114), which spells the header
 * differently in both of the two ways it can:
 *
 *     Your balance at The Bank of Godfrey (#8) is:
 *     On deposit: 57137 copper farthings
 */
describe('a bank states what it holds, and only for itself', () => {
  const feeder = () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch, tails } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
      // The prompt first, then what the server printed after it — the order
      // `SessionManager.publishLine` uses, and the order the server wrote them.
      for (const tail of tails ?? []) tracker.apply(tail);
    };
    return { tracker, feed };
  };

  /*
   * The prompt is not decoration here. A batch closes on the status line — the
   * server having moved on is what says the record is whole — so a transcript
   * replayed without it leaves the batch open and nothing reaches the tracker.
   * Every capture has it; a test that omits it is testing a wire that does not
   * exist.
   */
  const balance = (feed: (t: string) => void, header: string, copper: string): void => {
    feed(header);
    feed(`On deposit: ${copper}`);
    feed('[HP=334/KAI=27]:');
  };

  const purse = (feed: (t: string) => void, copper: number): void => {
    feed('You are carrying sandals');
    feed('You have no keys.');
    feed(`Wealth: ${copper} copper farthings`);
    feed('Encumbrance: 868/4800 - Light [18%]');
    feed('[HP=334/KAI=27]:');
  };

  it('reads the balance the vault stated', () => {
    const { tracker, feed } = feeder();
    balance(
      feed,
      'Your balance at Bank of Godfrey is:',
      '310335 copper farthings [3,103.35 gold crowns]'
    );
    expect(tracker.current.banks).toEqual([
      { shop: null, name: 'Bank of Godfrey', copper: 310335, at: expect.any(Number) }
    ]);
  });

  /*
   * The bracketed figure is the server's own arithmetic over the same total,
   * exactly as `Wealth:` is over the five denominations. Keeping it would be a
   * second copy of one fact, and it is the *separated* one — reading it as the
   * balance would make 310335 into 3.
   */
  it('keeps the copper and never the conversion beside it', () => {
    const { tracker, feed } = feeder();
    balance(
      feed,
      'Your balance at Bank of Godfrey is:',
      '310335 copper farthings [3,103.35 gold crowns]'
    );
    expect(tracker.current.banks[0]?.copper).toBe(310_335);
  });

  /*
   * MajorMUD prints `The` and the realm's own shop id; GreaterMUD prints
   * neither. Left in the name, `(#8)` would make one vault into two.
   */
  it('lifts the shop id out of the name and drops the article', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '57137 copper farthings');
    expect(tracker.current.banks).toEqual([
      { shop: 8, name: 'Bank of Godfrey', copper: 57137, at: expect.any(Number) }
    ]);
  });

  /*
   * The inversion this state does not otherwise make. `bank` answers for the
   * vault the character is standing in and says nothing whatever about the
   * others, so replacing the list would empty a bank on the word of a command
   * that never mentioned it.
   */
  it('leaves every other bank alone', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    balance(feed, 'Your balance at Rhudaur Bank is:', '42 copper farthings');
    expect(tracker.current.banks.map((b) => [b.name, b.copper])).toEqual([
      ['Bank of Godfrey', 310_335],
      ['Rhudaur Bank', 42]
    ]);
  });

  it('replaces a vault\u2019s own figure rather than listing it twice', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '400000 copper farthings');
    expect(tracker.current.banks).toEqual([
      { shop: 8, name: 'Bank of Godfrey', copper: 400_000, at: expect.any(Number) }
    ]);
  });

  /*
   * The vault under two spellings at once, which is what a character gets by
   * being read on one realm and then on a derivative that prints the id. The
   * id has to win over the whole list rather than over whichever row comes
   * first — otherwise the unided row is updated, the ided row is left behind,
   * and the card's total counts one vault twice.
   */
  it('folds a name-keyed row into the id that arrives for it', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '50 copper farthings');
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '100 copper farthings');
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '999 copper farthings');
    expect(tracker.current.banks).toEqual([
      { shop: 8, name: 'Bank of Godfrey', copper: 999, at: expect.any(Number) }
    ]);
  });

  /* Two vaults that genuinely are two vaults stay two, ids or not. */
  it('keeps distinct vaults distinct', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey (#8) is:', '50 copper farthings');
    balance(feed, 'Your balance at Bank of Albion (#185) is:', '100 copper farthings');
    expect(tracker.current.banks.map((b) => b.shop)).toEqual([8, 185]);
  });

  it('has no banks before one has answered', () => {
    const { tracker } = feeder();
    expect(tracker.current.banks).toEqual([]);
  });

  /*
   * A balance outlives the socket, because `bank` answers only for the counter
   * the character is standing at: a figure read in Godfrey is unreadable again
   * until somebody walks back there. The seeding happens at `reset()` and not
   * at `useVaults`, which is exactly where the realm's player registry is
   * seeded and for the same reason — a reconnect is a new session, and has to
   * be filled in like the first one.
   */
  it('restores what the banks said before this session, with the time they said it', () => {
    const kept = [{ shop: 8, name: 'Bank of Godfrey', copper: 310_335, at: 1_600_000_000_000 }];
    const { tracker } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      recallBanks: () => kept
    });
    tracker.reset();

    expect(tracker.current.banks).toEqual(kept);
  });

  /* Copied on the way in: a session must not be able to edit the record. */
  it('does not hand the store a reference into live state', () => {
    const kept = [{ shop: 8, name: 'Bank of Godfrey', copper: 310_335, at: 1_600_000_000_000 }];
    const { tracker, feed } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      recallBanks: () => kept
    });
    tracker.reset();
    balance(feed, 'Your balance at Bank of Godfrey is:', '999 copper farthings');

    expect(kept[0]?.copper).toBe(310_335);
  });

  it('writes a balance down the moment a vault states one', () => {
    const written: number[] = [];
    const { tracker, feed } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      rememberBanks: (banks) => written.push(banks.length)
    });
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    balance(feed, 'Your balance at Rhudaur Bank is:', '42 copper farthings');

    // The whole merged list each time, not the entry that moved: the merge is
    // `withBankBalance`'s and re-deriving it in the store would be a second
    // copy of the rule that decides when two printed names are one vault.
    expect(written).toEqual([1, 2]);
  });

  it('takes a deposit out of the purse', () => {
    const { tracker, feed } = feeder();
    purse(feed, 102_351);
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * The deposit's own sentence names no bank — but the `bank` that answered in
   * this room did, and the character has not moved since. That is the
   * maintained-listing shape: a command establishes the figure and the
   * sentences the server volunteers keep it true.
   */
  it('credits the vault named by the bank in this room', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    purse(feed, 102_351);
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.banks[0]?.copper).toBe(412_686);
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * And nothing at all when no bank has spoken here. The room is not a
   * substitute: it resolves to a bank shop only with a realm file loaded, the
   * room matched and a shop recorded for it, and crediting on that chain
   * attributes money to the wrong vault rather than to none.
   */
  it('credits nothing when no bank has answered in this room', () => {
    const { tracker, feed } = feeder();
    purse(feed, 102_351);
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.banks).toEqual([]);
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * The vault belongs to the room it answered in, exactly as a shop's listing
   * does. Walk to the next town and deposit without asking, and there is
   * nothing to credit — which is absence, not the wrong bank.
   */
  it('forgets the vault once the character has walked away', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    purse(feed, 102_351);
    feed('Silverwood Glade');
    feed('Obvious exits: north');
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.banks[0]?.copper).toBe(310_335);
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * The other half of the round trip, and the reason the classifier splits a
   * prompt's tail at all: this sentence arrives on the prompt's own framed
   * line, so for three phases no rule could see it (`logs/2026-08-30_23-00-16`).
   */
  it('reads a withdrawal the server glued to the prompt', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    purse(feed, 0);
    feed('[HP=334/KAI=27]:You withdrew 20000 copper farthings.');
    expect(tracker.current.inventory.wealth).toBe(20_000);
    expect(tracker.current.banks[0]?.copper).toBe(290_335);
  });

  /*
   * A vault cannot go below nothing. A balance that has drifted is a reading
   * to correct with one `bank`; a negative one is a bug wearing a number.
   */
  it('never draws a vault below zero', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '100 copper farthings');
    feed('You withdrew 20000 copper farthings.');
    expect(tracker.current.banks[0]?.copper).toBe(0);
  });

  /*
   * Null is not zero. Depositing against a purse nobody has counted must not
   * invent the figure this transaction happened to name.
   */
  it('leaves an uncounted purse uncounted', () => {
    const { tracker, feed } = feeder();
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.inventory.wealth).toBeNull();
  });
});

/*
 * Putting something on and taking it off, which moves an item without moving
 * it anywhere: it was carried before and it is carried after.
 *
 * Captured whole, wrap included, and replayed line for line below:
 *
 *     [HP=34]:i
 *     You are carrying padded helm (Head), padded gloves (Hands), padded pants
 *     (Legs), padded boots (Feet), quarterstaff
 *     [HP=34]:ar qua
 *     You are now holding quarterstaff.
 *     [HP=34]:rem boo
 *     You have removed padded boots.
 *     [HP=34]:ar boo
 *     You are now wearing padded boots.
 *
 * The listing is the only line in that capture that names a slot. Everything
 * after it is a sentence about an item with no slot in it, which is why the
 * slot has to be remembered rather than read.
 */
describe('wearing and removing', () => {
  const feeder = () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    /** The capture's own listing, wrapped where the server wrapped it. */
    const listed = (): void => {
      feed('[HP=34]:');
      feed('You are carrying padded helm (Head), padded gloves (Hands), padded pants');
      feed('(Legs), padded boots (Feet), quarterstaff');
      feed('You have no keys.');
      feed('Wealth: 0 copper farthings');
      feed('Encumbrance: 260/3360 - None [7%]');
      feed('[HP=34]:');
    };
    return { tracker, feed, listed };
  };

  const item = (tracker: CharacterTracker, name: string) =>
    tracker.current.inventory.items.find((held) => held.name === name);

  it('splits the listing into a name and a slot', () => {
    const { tracker, listed } = feeder();
    listed();
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded helm', source: 'wire', slot: 'Head', equipped: true, charges: null },
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null },
      { name: 'padded pants', source: 'wire', slot: 'Legs', equipped: true, charges: null },
      { name: 'padded boots', source: 'wire', slot: 'Feet', equipped: true, charges: null },
      { name: 'quarterstaff', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });

  /* Taking something off is not dropping it: it stays in the pack. */
  it('keeps a removed item, and only takes its slot away', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You have removed padded boots.');
    expect(item(tracker, 'padded boots')).toEqual({
      name: 'padded boots',
      source: 'wire',
      slot: null,
      equipped: false,
      charges: null
    });
    expect(tracker.current.room.items).toEqual([]);
  });

  /*
   * The point of the whole exercise. `You are now wearing padded boots.` says
   * nothing about where the boots went; the listing said `(Feet)` before they
   * came off, so that is where they go back.
   */
  it('puts the slot back from what the listing said, with no second `i`', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You have removed padded boots.');
    feed('You are now wearing padded boots.');
    expect(item(tracker, 'padded boots')).toEqual({
      name: 'padded boots',
      source: 'wire',
      slot: 'Feet',
      equipped: true,
      charges: null
    });
  });

  /*
   * And the honest half: a slot no listing has ever named is not invented. The
   * quarterstaff was bought after the last `i`, so the client knows it is in
   * use and does not know where.
   */
  it('says in use without naming a slot it has never been told', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You are now holding quarterstaff.');
    expect(item(tracker, 'quarterstaff')).toEqual({
      name: 'quarterstaff',
      source: 'wire',
      slot: null,
      equipped: true,
      charges: null
    });
  });

  /* Wielding and wearing are one block type, so both reach the same consumer. */
  it('reads holding as equipping', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You are now holding quarterstaff.');
    feed('You have removed quarterstaff.');
    expect(item(tracker, 'quarterstaff')?.equipped).toBe(false);
    feed('You are now holding quarterstaff.');
    expect(item(tracker, 'quarterstaff')?.equipped).toBe(true);
  });

  /*
   * Something worn before any listing has been asked for. Refusing to add it
   * would leave the card silent about an item the server has just confirmed the
   * character is holding — and the next `i` replaces the lot anyway.
   */
  it('adds something equipped that no listing has mentioned', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are now wearing padded boots.');
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded boots', source: 'wire', slot: null, equipped: true, charges: null }
    ]);
  });

  /* A lit lantern is equipped by the same sentence family. */
  it('reads lighting something as equipping it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You lit the lantern.');
    expect(item(tracker, 'lantern')?.equipped).toBe(true);
  });

  /* The remembered slot outlives the listing that taught it. */
  it('survives a listing that no longer mentions the item', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You have removed padded boots.');
    feed('You dropped padded boots.');
    feed('You took padded boots.');
    feed('You are now wearing padded boots.');
    expect(item(tracker, 'padded boots')?.slot).toBe('Feet');
  });

  /* And the whole capture, in order, ending where it ended. */
  it('replays the capture', () => {
    const { tracker, feed, listed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    listed();
    feed('You are now holding quarterstaff.');
    feed('You have removed padded boots.');
    feed('You have removed quarterstaff.');
    feed('You are now holding quarterstaff.');
    feed('You are now wearing padded boots.');
    feed('You have removed padded boots.');
    feed('You are now wearing padded boots.');
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded helm', source: 'wire', slot: 'Head', equipped: true, charges: null },
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null },
      { name: 'padded pants', source: 'wire', slot: 'Legs', equipped: true, charges: null },
      { name: 'padded boots', source: 'wire', slot: 'Feet', equipped: true, charges: null },
      { name: 'quarterstaff', source: 'wire', slot: null, equipped: true, charges: null }
    ]);
  });
});

describe('loot and listings from other realms', () => {
  it('puts dropped coins on the floor until the next look replaces them', () => {
    const t = play([
      '[HP=159]:',
      'Blah Blah',
      'Obvious exits: north',
      '18 gold drop to the ground.',
      '3 silver drop to the ground.'
    ]);
    /*
     * Coins are `room.cash` now, not rows in the item list: `18 gold` among
     * the items landed in the encumbrance count and read as something to
     * `get` by name. Two drops fold into one pile, and the total is the
     * measured ladder's.
     */
    expect(t.current.room.items).toEqual([]);
    expect(t.current.room.cash).toMatchObject({ gold: 18, silver: 3, totalCopper: 1830 });
  });

  it('reads the MajorMUD party listing with its middle rank and percentages', () => {
    const t = play([
      '[HP=100]:',
      'The following people are in your travel party:',
      '  Slayer OfSouls                 (Gypsy)      [M: 81%] [H: 76%]   - Midrank',
      '  Dungeon Breath                 (Paladin)    [M: 68%] [H: 84%]   - Frontrank',
      '[HP=100]:'
    ]);
    expect(t.current.party.members).toEqual([
      partyMember('Slayer', {
        className: 'Gypsy',
        health: 0.76,
        mana: 0.81,
        pool: 'MA',
        rank: 'mid'
      }),
      partyMember('Dungeon', {
        className: 'Paladin',
        health: 0.84,
        mana: 0.68,
        pool: 'MA',
        rank: 'front'
      })
    ]);
  });

  /* MajorMUD prints a kai class's column as `[K:`, and the card labels it so. */
  it('reads a kai column as kai', () => {
    const t = play([
      '[HP=100]:',
      'The following people are in your travel party:',
      '  Slayer OfSouls                 (Mystic)     [K:  2%] [H: 76%]   - Midrank',
      '  Dungeon Breath                 (Paladin)    [M: 68%] [H: 84%]   - Frontrank',
      '[HP=100]:'
    ]);
    expect(t.current.party.members.map((member) => [member.name, member.pool])).toEqual([
      ['Slayer', 'KAI'],
      ['Dungeon', 'MA']
    ]);
  });
});

describe('the pack listing, as captured buying from a shop', () => {
  it('reads a counted entry as that many instances, and a charge as its own field', () => {
    const t = play([
      '[HP=38/MA=10]:',
      'You are carrying torch (Readied/79), 2 scroll of magic missile',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 10/2400 - None [0%]',
      '[HP=38/MA=10]:'
    ]);
    expect(t.current.inventory.items).toEqual([
      { name: 'torch', source: 'wire', slot: 'Readied', equipped: true, charges: 79 },
      {
        name: 'scroll of magic missile',
        source: 'wire',
        slot: null,
        equipped: false,
        charges: null
      },
      {
        name: 'scroll of magic missile',
        source: 'wire',
        slot: null,
        equipped: false,
        charges: null
      }
    ]);
  });

  /*
   * `glowing pearl (Readied/0)` — Vaelor's real listing, 2026-08-27. The
   * server treats it as absent (`use glowing pearl` → `You don't have glowing
   * pearl.`), so zero is a fact worth keeping and is emphatically not the same
   * as "the listing did not count".
   */
  it('keeps a spent charge as zero rather than as nothing said', () => {
    const t = play([
      '[HP=38/MA=10]:',
      'You are carrying glowing pearl (Readied/0), quarterstaff',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 10/2400 - None [0%]',
      '[HP=38/MA=10]:'
    ]);
    expect(t.current.inventory.items).toEqual([
      { name: 'glowing pearl', source: 'wire', slot: 'Readied', equipped: true, charges: 0 },
      { name: 'quarterstaff', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });
});

describe('coins off the floor', () => {
  /*
   * Counts one denomination up and converts nothing.
   *
   * This used to add `count × COIN_IN_COPPER` to `wealth`, and that table was
   * wrong — measured against the corpus and against this realm the ladder is
   * 1 / 10 / 100 / 10 000 / 1 000 000, so every platinum piece understated the
   * purse tenfold and every runic coin a hundredfold. With the counts kept
   * there is nothing to convert: `Wealth:` is the server's own arithmetic.
   */
  it('counts the coin picked up and takes it off the floor', () => {
    const t = play([
      '[HP=34]:',
      'You are carrying Nothing!',
      'You have no keys.',
      'Wealth: 5 copper farthings',
      'Encumbrance: 0/2400 - None [0%]',
      '[HP=34]:',
      'Blah',
      'Obvious exits: north',
      '3 silver drop to the ground.',
      'You picked up 3 silver nobles'
    ]);
    // The listing enumerated and named no silver, so it was zero; three were
    // picked up. Wealth is the figure the listing stated and is not recomputed.
    expect(t.current.inventory.coins.silver).toBe(3);
    expect(t.current.inventory.wealth).toBe(5);
    // Off the floor's coins, where the drop line put them (todo 746).
    expect(t.current.room.cash?.silver).toBe(0);
    expect(t.current.room.items).toEqual([]);
    expect(t.current.inventory.items).toEqual([]);
  });

  /*
   * The floor's coins are `room.cash`, not items, and a pick-up takes them
   * from there and leaves an item named after the coin alone (todo 746). Wire,
   * `logs/2026-09-04_20-39-52_festus:715`; the pick-up in that room is
   * constructed.
   */
  /* Another player's pick-up names no count: the pile goes unknown (todo 757). */
  it('leaves the floor’s coins unknown when another player takes some, and items by name', () => {
    const t = play([
      '[HP=86/MA=18]:',
      'Temple Street, Eastern End',
      'You notice 5 gold crowns, rope here.',
      'Also here: Faramir.',
      'Obvious exits: north, south',
      '[HP=86/MA=18]:',
      'Faramir picks up some gold crowns',
      'Faramir picks up rope.'
    ]);
    expect(t.current.room.cash).toBeNull();
    expect(t.current.room.items).toEqual([]);
  });

  it('takes the coins off the floor and leaves an item named after them', () => {
    const t = play([
      '[HP=86/MA=18]:',
      'Temple Street, Eastern End',
      'You notice 3 silver nobles, silver holy amulet here.',
      'Also here: thin guardsman.',
      'Obvious exits: north, south, east, west',
      '[HP=86/MA=18]:',
      'You picked up 3 silver nobles.'
    ]);
    expect(t.current.room.items.map((item) => item.name)).toEqual(['silver holy amulet']);
    expect(t.current.room.cash?.silver).toBe(0);
  });

  /*
   * A coin drop: `You dropped 10 gold crowns` (GreaterMUD `DropCommand.cs:115`,
   * no full stop), and the room's `Shooting dropped some gold crowns.`
   * (captures/060:40). Unread, the purse kept the dropped coins.
   */
  it('takes dropped coins out of the purse and onto the floor', () => {
    const t = play([
      '[HP=34]:',
      'You are carrying 61 gold crowns',
      'You have no keys.',
      'Wealth: 6100 copper farthings',
      'Encumbrance: 0/2400 - None [0%]',
      '[HP=34]:',
      'Temple Street, Eastern End',
      'You notice 5 gold crowns here.',
      'Obvious exits: north, south',
      '[HP=34]:',
      'You dropped 10 gold crowns'
    ]);
    expect(t.current.inventory.coins.gold).toBe(51);
    expect(t.current.inventory.wealth).toBe(5100);
    expect(t.current.room.cash?.gold).toBe(15);
    expect(t.current.room.items).toEqual([]);
  });

  it('leaves the floor’s coins unknown when another player drops some', () => {
    const t = play([
      '[HP=86/MA=18]:',
      'Temple Street, Eastern End',
      'You notice 5 gold crowns here.',
      'Also here: Shooting.',
      'Obvious exits: north, south',
      '[HP=86/MA=18]:',
      'Shooting dropped some gold crowns.'
    ]);
    expect(t.current.room.cash).toBeNull();
    expect(t.current.room.items).toEqual([]);
  });

  it('leaves a denomination nothing has counted uncounted', () => {
    // No listing has been seen, so nobody has said how many silver there are.
    // Adding to that would claim the three picked up were the whole purse.
    const t = play(['[HP=34]:', 'Blah', 'Obvious exits: north', 'You picked up 3 silver nobles']);
    expect(t.current.inventory.coins.silver).toBeNull();
  });
});

describe('coins in the pack listing', () => {
  /*
   * Counted, and not items.
   *
   * They were matched by this exact regex and then *dropped*, on the reasoning
   * that `Wealth:` already said it — one number where the listing gives five.
   * `51 gold crowns, 7 copper farthings` beside `Wealth: 5107` is also what
   * settles what `Wealth:` is: the server's own total, 51 × 100 + 7.
   */
  it('are counted per denomination, and are not items', () => {
    const t = play([
      '[HP=56/KAI=3]:',
      'You are carrying 51 gold crowns, 7 copper farthings, padded helm (Head), torch',
      'You have no keys.',
      'Wealth: 5107 copper farthings',
      'Encumbrance: 359/3360 - None [10%]',
      '[HP=56/KAI=3]:'
    ]);
    expect(t.current.inventory.items.map((item) => item.name)).toEqual(['padded helm', 'torch']);
    expect(t.current.inventory.wealth).toBe(5107);
    expect(t.current.inventory.coins).toEqual({
      runic: 0,
      platinum: 0,
      gold: 51,
      silver: 0,
      // The listing enumerates, so a denomination it does not name is none —
      // which is what lets a pick-up count up from a number afterwards.
      copper: 7
    });
  });

  it('reads all five, richest first, as the server prints them', () => {
    // `65 runic coins, 51 platinum pieces, 118 gold crowns` with
    // `Wealth: 65521800` is the corpus sample that pins the whole ladder
    // (captures/044): 65 000 000 + 510 000 + 11 800, exactly.
    const t = play([
      '[HP=649/MA=290]:',
      'You are carrying 65 runic coins, 51 platinum pieces, 118 gold crowns, light ball',
      'You have no keys.',
      'Wealth: 65521800 copper farthings',
      'Encumbrance: 1587/4320 - Medium [36%]',
      '[HP=649/MA=290]:'
    ]);
    expect(t.current.inventory.coins).toEqual({
      runic: 65,
      platinum: 51,
      gold: 118,
      silver: 0,
      copper: 0
    });
    expect(t.current.inventory.items.map((item) => item.name)).toEqual(['light ball']);
  });

  /*
   * `wealth` states the same five facts the `i` listing does, in one line for a
   * fifth of the output. Captured live 2026-08-28 by `npm run probe:tour`,
   * which found it as the one unread line of the run worth reading — the
   * arithmetic checks against the `Wealth: 225034` from the same session.
   */
  it('reads the purse off the one-line answer to `wealth`', () => {
    const t = play([
      '[HP=101/KAI=5]:',
      'You have 22 platinum pieces, 50 gold crowns, 3 silver nobles, 4 copper farthings.'
    ]);
    expect(t.current.inventory.coins).toEqual({
      runic: 0,
      platinum: 22,
      gold: 50,
      silver: 3,
      copper: 4
    });
    // The total is the server's own arithmetic and is not computed here.
    expect(t.current.inventory.wealth).toBeNull();
  });

  /*
   * The refusal that keeps the loose frame safe: the noun after a number is
   * realm data, so the pattern cannot name the denominations — and this is
   * where a sentence of the same shape about something else is dropped rather
   * than becoming a purse.
   */
  it('refuses a sentence of the same shape that names no denomination', () => {
    const t = play([
      '[HP=101/KAI=5]:',
      'You have 22 platinum pieces, 50 gold crowns, 3 silver nobles, 4 copper farthings.',
      'You have 3 lives left.'
    ]);
    expect(t.current.inventory.coins.platinum).toBe(22);
  });

  it('starts a session knowing nothing about any of them', () => {
    const t = play(['[HP=34]:']);
    expect(t.current.inventory.coins).toEqual({
      runic: null,
      platinum: null,
      gold: null,
      silver: null,
      copper: null
    });
  });
});

describe('lives, and the word for the load', () => {
  it('keeps the lives the stat sheet states and counts a gain onto them', () => {
    const tracker = play([
      'Name:   Rayzor              Lives/CP: 3/12',
      'Race:   Human      Exp:      1500   Perception:  20',
      'Class:  Warrior    Level:    4      Stealth:     10',
      'Hits:   98/400     Armour Class: 12/3   Thievery:    5',
      'Mana:   50/120     Spellcasting: 12     Traps:       3',
      '[HP=98/MA=50]:',
      'You gain 2 additional lives.'
    ]);
    expect(tracker.current.progress.lives).toBe(5);
  });

  /*
   * The sheet stars the mana figures while an item or effect raises the maximum
   * (`HasManaAdder`, GreaterMUD `Player.cs:3700`, printed at `:7088`):
   * `captures/214`:10, and 227 of the user's own sessions (todo 801). Unread,
   * the whole row went, Spellcasting and Traps with it.
   */
  it('reads a starred mana row', () => {
    const tracker = play([
      'Name: Ruby Red                         Lives/CP:      9/0',
      'Race: Dwarf       Exp: 143136004       Perception:     62',
      'Class: Paladin    Level: 36            Stealth:         0',
      'Hits:   442/442   Armour Class:  64/16 Thievery:        0',
      'Mana: *  98/98    Spellcasting: 133    Traps:           0',
      '                                       Picklocks:       0',
      '[HP=442/442,MA=98/98]:'
    ]);
    expect(tracker.current.vitals.manaMax).toBe(98);
    expect(tracker.current.progress.spellcasting).toBe(133);
  });

  /* An unknown plus two is not two. */
  it('does not count a gain before any sheet has stated a total', () => {
    const tracker = play(['[HP=98/MA=50]:', 'You gain 2 additional lives.']);
    expect(tracker.current.progress.lives).toBeNull();
  });

  it("keeps the server's own word for the load, from the listing and from the bare line", () => {
    const tracker = play([
      'You are carrying Nothing!',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 0/2400 - None [0%]',
      '[HP=98/MA=50]:'
    ]);
    expect(tracker.current.inventory).toMatchObject({
      encumbrance: 0,
      encumbranceMax: 2400,
      encumbranceWord: 'None'
    });
    const bare = play(['[HP=98/MA=50]:', 'Encumbrance: 500/3360 - Light [14%]']);
    expect(bare.current.inventory.encumbranceWord).toBe('Light');
  });

  /*
   * GreaterMUD writes `Encumbrance:` (`InventoryCommand.cs`) and MajorMUD
   * writes `Encumberance:` — 16 readable lines of the corpus against 5
   * (captures/004, /009, /010, /012, /024, /065, /111; /044 prints the word
   * three times as a bare label with no figures behind it, which the anchored
   * rule rightly refuses). Reading only the first spelling
   * cost a MajorMUD character the figure twice over: the bare line said
   * nothing, and inside the `i` listing the line matched no qualifier at all,
   * so it folded onto the end of `Wealth:` instead of terminating the block.
   */
  it("reads MajorMUD's own spelling of the word", () => {
    const listed = play([
      'You are carrying a torch',
      'You have no keys.',
      'Wealth: 40 copper farthings',
      'Encumberance: 609/3504 - Light',
      '[HP=98/MA=50]:'
    ]);
    expect(listed.current.inventory).toMatchObject({
      encumbrance: 609,
      encumbranceMax: 3504,
      encumbranceWord: 'Light'
    });
    const bare = play(['[HP=98/MA=50]:', 'Encumberance: 489/3504 - None']);
    expect(bare.current.inventory.encumbrance).toBe(489);
  });

  // captures/004:285-292: a blow lands between the listing's last line and the prompt.
  it('ends the listing at its last line, so a blow after it is not folded in', () => {
    const t = play([
      '[HP=68/MA=50]:',
      'You are carrying 13 gold crowns, rigid leather pants (Legs), 2 rigid leather',
      'pants, glowing warhammer, hard leather helm',
      'You have the following keys: bone key.',
      'Wealth: 1300 copper farthings',
      'Encumberance: 1899/4032 - Medium',
      'Frost serpent fires a frost jet at you for 16 damage!',
      '[HP=58/MA=50]:'
    ]);
    expect(t.current.inventory).toMatchObject({
      encumbrance: 1899,
      encumbranceMax: 4032,
      encumbranceWord: 'Medium'
    });
    expect(t.current.tally.taken).toMatchObject({ hits: 1, damage: 16 });
  });
});

/*
 * The realm records a `Worn` code per item and the listing prints a word per
 * worn item, and neither says the other. A listing that names an item the
 * realm knows teaches the pair, realm-wide — so a pair of boots this session
 * never saw listed reads `(Feet)` the first time it goes on, with no `i`.
 *
 * And where **no** listing has ever taught the code, the realm file's own
 * reading of it stands in, marked `slotSource: 'realm'` so the card can say
 * whose word it is. A disagreement is not that case: two words for one code
 * is a code that does not decide the word here, and the realm's reading would
 * be a guess between them.
 */
describe('what the listing calls a worn slot, learned per Worn code', () => {
  /** Three pairs of boots on code 5 and a helm on code 2, as the realm would list them. */
  function bootsRealm(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-slots-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = {
      v: 6,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      items: [
        { id: 1, n: 'padded boots', type: 3, worn: 5 },
        { id: 2, n: 'leather boots', type: 3, worn: 5 },
        { id: 3, n: 'iron boots', type: 3, worn: 5 },
        { id: 4, n: 'padded helm', type: 3, worn: 2 },
        // `kind` 3 is two-handed sharp, 2 one-handed sharp (`WEAPON_CLASS`).
        {
          id: 5,
          n: 'wicked bone scythe',
          type: 1,
          worn: 1,
          wpn: { min: 20, max: 65, spd: 1000, str: 50, kind: 3 }
        },
        {
          id: 6,
          n: 'ethereal dagger',
          type: 1,
          worn: 1,
          wpn: { min: 5, max: 15, spd: 900, str: 10, kind: 2 }
        }
      ]
    };
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(header) + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /** A lore that remembers slot words in memory, through the shared rules. */
  function slotLore(): MobLore & { taught: Map<number, SlotLoreEntry> } {
    const taught = new Map<number, SlotLoreEntry>();
    return {
      ...NO_LORE,
      taught,
      slotWordsFor: (worn) => taught.get(worn)?.words ?? [],
      observeSlot: (worn, word, at) => {
        const next = learnSlot(taught.get(worn), word, at);
        if (next) taught.set(worn, next);
      }
    };
  }

  const LISTING = [
    '[HP=34]:',
    'You are carrying padded boots (Feet), padded helm (Head)',
    'You have no keys.',
    'Wealth: 0 copper farthings',
    'Encumbrance: 500/3360 - None [14%]',
    '[HP=34]:'
  ];

  it('names the slot of boots never listed worn, from a pair that was', () => {
    const lore = slotLore();
    const tracker = play([...LISTING, 'You are now wearing leather boots.'], bootsRealm(), lore);
    expect(lore.taught.get(5)?.words).toEqual(['Feet']);
    expect(lore.taught.get(2)?.words).toEqual(['Head']);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(true);
    expect(boots?.slot).toBe('Feet');
  });

  it('learns from somebody else’s kit as readily as from its own', () => {
    const lore = slotLore();
    const tracker = play(
      [
        '[ Vaelor ]',
        'He is equipped with:',
        '',
        'iron boots                     (Feet)',
        '<empty>                        (Head)',
        '[HP=34]:',
        'You are now wearing leather boots.'
      ],
      bootsRealm(),
      lore
    );
    expect(lore.taught.get(5)?.words).toEqual(['Feet']);
    // `<empty>` is a bare slot, not an item, and teaches nothing about code 2.
    expect(lore.taught.get(2)).toBeUndefined();
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.slot).toBe('Feet');
  });

  /* Two words for one code is not a vote; the card goes back to `in use`. */
  it('refuses to name a slot the listings have disagreed about', () => {
    const lore = slotLore();
    lore.observeSlot(5, 'Boots', 1);
    const tracker = play([...LISTING, 'You are now wearing leather boots.'], bootsRealm(), lore);
    expect(lore.taught.get(5)?.words).toEqual(['Boots', 'Feet']);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(true);
    expect(boots?.slot).toBeNull();
  });

  /*
   * MajorMUD prints the weapon hand two ways, so the realm's lore holds both
   * for code 1 (OCI `mob-lore.json`, realm `majormud`). Read as a disagreement,
   * Soul's scythe went in hand in no slot and a monster row said it was not
   * carried at all (OCI, 2026-12-28 22:01:00 UTC).
   */
  it('names the weapon hand from its two spellings, the one for the weapon held', () => {
    const lore = slotLore();
    lore.observeSlot(1, 'Two handed', 1);
    lore.observeSlot(1, 'Weapon Hand', 1);
    const tracker = play(
      [...LISTING, 'You are now holding wicked bone scythe.'],
      bootsRealm(),
      lore
    );
    const scythe = tracker.current.inventory.items.find((i) => i.name === 'wicked bone scythe');
    expect(scythe?.equipped).toBe(true);
    expect(scythe?.slot).toBe('Two handed');
    const dagger = play(
      [...LISTING, 'You are now holding ethereal dagger.'],
      bootsRealm(),
      lore
    ).current.inventory.items.find((i) => i.name === 'ethereal dagger');
    expect(dagger?.slot).toBe('Weapon Hand');
  });

  /*
   * MajorMUD says nothing of the weapon a `wear` replaces, both ways round.
   * Read as still worn, Soul's dagger was left out of the put-back and the
   * shield was refused three times (OCI, 2026-12-29 15:13:05 to 15:13:40 UTC).
   */
  it('takes the old weapon off on the line for the new one', () => {
    const lore = slotLore();
    lore.observeSlot(1, 'Two handed', 1);
    lore.observeSlot(1, 'Weapon Hand', 1);
    const swapped = [
      '[HP=34]:',
      'You are carrying aegis shield (Off-Hand), ethereal dagger (Weapon Hand), wicked bone scythe',
      ...LISTING.slice(2),
      'You have removed aegis shield.',
      'You are now holding wicked bone scythe.'
    ];
    const slots = (lines: string[]): Array<[string, string | null, boolean]> =>
      play(lines, bootsRealm(), lore).current.inventory.items.map((i) => [
        i.name,
        i.slot,
        i.equipped
      ]);
    expect(slots(swapped)).toEqual([
      ['aegis shield', null, false],
      ['ethereal dagger', null, false],
      ['wicked bone scythe', 'Two handed', true]
    ]);
    const back = ['You are now holding ethereal dagger.', 'You are now wearing aegis shield.'];
    expect(slots([...swapped, ...back])).toEqual([
      ['aegis shield', 'Off-Hand', true],
      ['ethereal dagger', 'Weapon Hand', true],
      ['wicked bone scythe', null, false]
    ]);
  });

  /*
   * The case the third rung exists for: a character that bought and wore its
   * first kit, with nothing listed and nothing taught. The realm file has said
   * `Worn: 5` the whole time, and the card read `in use` until an `i` — the
   * command the maintained listing exists to save.
   */
  it('falls back to the realm file’s own word for a code nothing has taught', () => {
    const lore = slotLore();
    const tracker = play(['[HP=34]:', 'You are now wearing leather boots.'], bootsRealm(), lore);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(true);
    expect(boots?.slot).toBe('Feet');
    // And says whose word it is, because no listing has printed it.
    expect(boots?.slotSource).toBe('realm');
  });

  /* A listing's word carries no source: the server printed it. */
  it('marks nothing when a listing taught the code', () => {
    const lore = slotLore();
    const tracker = play([...LISTING, 'You are now wearing leather boots.'], bootsRealm(), lore);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.slot).toBe('Feet');
    expect(boots?.slotSource).toBeUndefined();
  });

  /* Taking it off takes the word and its source with it. */
  it('drops the realm’s word when the item comes off', () => {
    const lore = slotLore();
    const tracker = play(
      ['[HP=34]:', 'You are now wearing leather boots.', 'You have removed leather boots.'],
      bootsRealm(),
      lore
    );
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(false);
    expect(boots?.slot).toBeNull();
    expect(boots?.slotSource).toBeUndefined();
  });

  it('says nothing about an item the realm does not know', () => {
    const lore = slotLore();
    const tracker = play([...LISTING, 'You are now wearing silk slippers.'], bootsRealm(), lore);
    const slippers = tracker.current.inventory.items.find((i) => i.name === 'silk slippers');
    expect(slippers?.equipped).toBe(true);
    expect(slippers?.slot).toBeNull();
  });

  /* The session's own memory of the exact item still answers first. */
  it('prefers where this very item was last listed over what the code says', () => {
    const lore = slotLore();
    lore.observeSlot(5, 'Feet', 1);
    const tracker = play(
      [
        '[HP=34]:',
        'You are carrying padded boots (Footwear)',
        'You have no keys.',
        'Wealth: 0 copper farthings',
        'Encumbrance: 500/3360 - None [14%]',
        '[HP=34]:',
        'You have removed padded boots.',
        'You are now wearing padded boots.'
      ],
      bootsRealm(),
      lore
    );
    const boots = tracker.current.inventory.items.find((i) => i.name === 'padded boots');
    expect(boots?.slot).toBe('Footwear');
  });
});

/*
 * Dying takes everything off and leaves it in the pack, and at that moment
 * `CarriedItem.slot` is null on every item — a slot is where the *listing* said
 * something sits, and the listing no longer says. So a character standing up
 * after a death has a pack full of kit and nothing that knows which helm was on
 * its head. `CharacterState.loadout` is the memory that answers that.
 */
describe('what was in each worn slot', () => {
  const feeder = () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    return { tracker, feed };
  };

  /* The listing is the only thing that states a slot. */
  const listing = (feed: (t: string) => void, carrying: string): void => {
    feed(`You are carrying ${carrying}`);
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('Encumbrance: 868/4800 - Light [18%]');
    feed('[HP=334/KAI=27]:');
  };

  it('is learned from a listing that names a slot', () => {
    const { tracker, feed } = feeder();
    listing(feed, 'padded helm (Head), rope');
    expect(tracker.current.loadout).toEqual([
      { slot: 'Head', item: 'padded helm', at: expect.any(Number), locked: null }
    ]);
  });

  /* The state this exists for: everything off, everything still in the pack. */
  it('survives the kit coming off', () => {
    const { tracker, feed } = feeder();
    listing(feed, 'padded helm (Head)');
    listing(feed, 'padded helm');
    expect(tracker.current.inventory.items[0]?.equipped).toBe(false);
    expect(tracker.current.loadout).toHaveLength(1);
  });

  it('follows a swap made by hand', () => {
    const { tracker, feed } = feeder();
    listing(feed, 'padded helm (Head)');
    listing(feed, 'iron helm (Head), padded helm');
    expect(tracker.current.loadout).toEqual([
      { slot: 'Head', item: 'iron helm', at: expect.any(Number), locked: null }
    ]);
  });

  it('has none before a listing has named one', () => {
    const { tracker } = feeder();
    expect(tracker.current.loadout).toEqual([]);
  });

  /*
   * Restored at `reset()` from the character's own record, beside the
   * balances, and for the same reason: a reconnect is a new session and has to
   * be seeded like the first one.
   */
  it('is restored from the record on a new connection', () => {
    const kept = [{ slot: 'Head', item: 'padded helm', at: 1_600_000_000_000, locked: null }];
    const { tracker } = feeder();

    tracker.useBelongings({ ...NO_BELONGINGS, recallLoadout: () => kept });
    tracker.reset();

    expect(tracker.current.loadout).toEqual(kept);
  });

  it('writes a slot down the moment a listing names one', () => {
    const written: string[][] = [];
    const { tracker, feed } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      rememberLoadout: (loadout) => written.push(loadout.map((worn) => worn.item))
    });
    listing(feed, 'padded helm (Head)');
    // The same listing again: nothing moved, so nothing is written.
    listing(feed, 'padded helm (Head)');

    expect(written).toEqual([['padded helm']]);
  });

  /*
   * festus's two swaps, `wea chalice` then `wea cros`, with no `i` between
   * (logs/2026-10-03_10-53-22_festus.log:944, 3742). Each sentence names no
   * slot; the listings before had named both items `(Off-Hand)`. The record
   * on disk and the next connection both hold the cross (todo 18).
   */
  it('keeps a swap made by hand in the saved record and across a reconnect', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-loadout-'));
    try {
      const file = path.join(dir, 'festus.json');
      const realm = 'orohost:2427';
      const record = new Belongings({ file, realm });
      const { tracker, feed } = feeder();
      tracker.useBelongings(record);
      tracker.reset();

      listing(feed, 'golden chalice (Off-Hand), large silvery cross');
      listing(feed, 'large silvery cross (Off-Hand), golden chalice');
      feed('You have removed large silvery cross.');
      feed('You are now wearing golden chalice.');
      expect(tracker.current.loadout).toEqual([
        { slot: 'Off-Hand', item: 'golden chalice', at: expect.any(Number), locked: null }
      ]);
      feed('You have removed golden chalice.');
      feed('You are now wearing large silvery cross.');
      record.close();

      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { loadout: unknown };
      expect(saved.loadout).toEqual([
        { slot: 'Off-Hand', item: 'large silvery cross', at: expect.any(Number), locked: null }
      ]);

      const next = feeder().tracker;
      next.useBelongings(new Belongings({ file, realm }));
      next.reset();
      expect(next.current.loadout.map((worn) => worn.item)).toEqual(['large silvery cross']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/*
 * The floor a search reveals, which is not the floor a look lists.
 *
 * Reproduced from the live realm, 2026-09-02, in Sarkhee's Jewellery: the room
 * block printed no `You notice` line at all, a `search` turned up four copper
 * farthings and two things, and a bare Enter afterwards reprinted the room
 * still listing nothing. Everything the search found used to be written into a
 * draft that `Obvious exits:` had already completed and discarded — parsed, and
 * read by nobody.
 */
describe('what a search turns up', () => {
  const inTheShop = [
    '[HP=40/MA=8]:',
    "Sarkhee's Jewellery",
    'Also here: Sarkhee.',
    'Obvious exits: east',
    '[HP=40/MA=8]:'
  ];

  it('lands on the room the character is standing in, not in a discarded draft', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings, scroll of minor healing, sash of the trainee here.'
    ]);

    const room = tracker.current.room;
    expect(room.name).toBe("Sarkhee's Jewellery");
    expect(room.hidden.map((item) => item.name)).toEqual([
      'scroll of minor healing',
      'sash of the trainee'
    ]);
    expect(room.hiddenCash?.copper).toBe(4);
    // And the open floor is untouched: the search did not put them there.
    expect(room.items).toEqual([]);
    expect(room.cash).toBeNull();
  });

  it("keeps a look's listing and a search's apart on the same floor", () => {
    const tracker = play([
      '[HP=40/MA=8]:',
      'Sewer Tunnel',
      'You notice a rusty key here.',
      'Obvious exits: north',
      '[HP=40/MA=8]:',
      { send: 'search' },
      'You notice 4 copper farthings here.'
    ]);

    expect(tracker.current.room.items.map((item) => item.name)).toEqual(['a rusty key']);
    expect(tracker.current.room.hidden).toEqual([]);
    expect(tracker.current.room.hiddenCash?.copper).toBe(4);
  });

  /*
   * Each search rolls each hidden copy, and the server keeps the most it
   * showed until an exit: Festus's key room, 2026-12-12 03:29:43.
   */
  it('keeps the most of each item any search here showed', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 ancient obsidian key, skull key, moldy key, diamond, 3 dragon key here.',
      { send: 'search' },
      'You notice 4 ancient obsidian key, skull key, diamond, 2 dragon key, runic key here.'
    ]);

    expect(tracker.current.room.hidden.map((item) => `${item.count ?? 1} ${item.name}`)).toEqual([
      '4 ancient obsidian key',
      '1 skull key',
      '1 moldy key',
      '1 diamond',
      '3 dragon key',
      '1 runic key'
    ]);
    // The find record counts each search by its own rolls.
    expect(
      tracker.current.room.searchShowed.map((item) => `${item.count ?? 1} ${item.name}`)
    ).toContain('2 dragon key');
    expect(tracker.current.room.searchShowed).toHaveLength(5);
  });

  /* The coins are not rolled, so a search that shows none says there are none. */
  it('keeps the items and loses the coins at a search that finds nothing', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings, scroll of minor healing here.',
      { send: 'search' },
      'Your search revealed nothing.'
    ]);

    expect(tracker.current.room.hidden.map((item) => item.name)).toEqual([
      'scroll of minor healing'
    ]);
    expect(tracker.current.room.hiddenCash).toBeNull();
  });

  /*
   * The directional refusal is an answer about an *exit* and says nothing about
   * the floor — and `Walker` sends one at every `Hidden/Searchable` edge it is
   * refused by, so acting on it would empty the list on every route.
   */
  it('is left alone by a fruitless search in a direction', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings here.',
      { send: 'search north' },
      'You notice nothing different to the north'
    ]);

    expect(tracker.current.room.hiddenCash?.copper).toBe(4);
  });

  /*
   * A reprint of the *same* room must not erase it, and this is the one thing
   * that made the feature useless in practice: `automation.idle` sends a bare
   * Enter every 45 seconds by default, `refreshRounds` re-reads the room, and
   * a loop queues an `rm` on every `*Combat Off*`. `items` survives all three
   * because the server reprints `You notice …` on a look — and the whole
   * reason this second floor exists is that it does **not**.
   */
  it('survives a reprint of the same room, which the server sends without it', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings, scroll of minor healing here.',
      // The idle keep-alive: a bare Enter, and the room comes back with no
      // `You notice` line at all.
      { send: '' },
      "Sarkhee's Jewellery",
      'Also here: Sarkhee.',
      'Obvious exits: east',
      '[HP=40/MA=8]:'
    ]);

    expect(tracker.current.room.hidden.map((item) => item.name)).toEqual([
      'scroll of minor healing'
    ]);
    expect(tracker.current.room.hiddenCash?.copper).toBe(4);
  });

  /*
   * `GetCommand` takes from the open floor, then from what this character's
   * search showed: a find picked up is no longer lying there, and one the open
   * floor also lists comes off the open floor first.
   */
  it('loses what is picked up, the open floor first', () => {
    const tracker = play([
      '[HP=40/MA=8]:',
      'Sewer Tunnel',
      'You notice a rusty key here.',
      'Obvious exits: north',
      '[HP=40/MA=8]:',
      { send: 'search' },
      'You notice scroll of minor healing, rusty key here.',
      'You took scroll of minor healing.',
      'You took rusty key.'
    ]);

    expect(tracker.current.room.items).toEqual([]);
    expect(tracker.current.room.hidden.map((item) => item.name)).toEqual(['rusty key']);
  });

  it('is left behind when the character walks out', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings here.',
      { send: 'e' },
      'Silver Street',
      'Obvious exits: north, south',
      '[HP=40/MA=8]:'
    ]);

    expect(tracker.current.room.name).toBe('Silver Street');
    expect(tracker.current.room.hidden).toEqual([]);
    expect(tracker.current.room.hiddenCash).toBeNull();
  });
});

/*
 * The nightly cleanup takes a `Remove@Maint` item out of the pack and says so
 * once per item (`GMUDServer.DoCleanup`, todo 01, 2026-09-17). Onto no floor:
 * the server poofs it. A weekly quest's end prints the same line once for the
 * whole stack (the realm's handoff, 2026-12-06, section 5.5), so the first
 * line takes every one and a cleanup's further lines find none.
 */
describe('the cleanup returning an item to its proper place', () => {
  it('takes every one of the item out of the pack, and onto no floor', () => {
    const tracker = play([
      '[HP=34]:',
      'You are carrying padded helm (Head), black star key, black star key',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 300/3360 - None [8%]',
      '[HP=34]:',
      'Your black star key has been returned to its proper place',
      'Your black star key has been returned to its proper place'
    ]);
    expect(
      tracker.current.inventory.items.filter((item) => item.name === 'black star key')
    ).toHaveLength(0);
    expect(tracker.current.inventory.items.map((item) => item.name)).toEqual(['padded helm']);
    expect(tracker.current.room.items).toEqual([]);
  });
});
