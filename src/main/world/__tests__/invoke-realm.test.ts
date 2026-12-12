import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { wireItem } from '../../../shared/entities';
import { chargeCapacity, countDecidesAWay } from '../../../shared/charges';
import { invokeChoices } from '../../../shared/invoke';
import { itemHitProcs, itemInvocation, useNegates } from '../../../shared/items';
import { WorldGraph } from '../WorldGraph';

/**
 * The blessing a carried weapon can be asked for, end to end on the shipped
 * realm.
 *
 * `AutoInvoke.test.ts` proves the decision against a fixture. What a fixture
 * cannot prove is that the fixture is *true of the realm* — and this feature
 * has a long data path behind it: the realm's `Abil-n` slots, the conversion,
 * `UseCount: -1` surviving it (format 25), the shipped file, `WorldGraph`'s
 * reader, and only then the reading. Every one of those was changed for this,
 * and a break in any of them leaves a switch that is on and does nothing.
 *
 * So this loads what actually ships and asks it the question the automation
 * asks. It skips where the file is absent, like every other realm-backed test
 * here.
 */
const file = path.resolve('resources/world/paradigm.jsonl.gz');
const available = fs.existsSync(file);
const graph = available ? WorldGraph.load(file) : null;

describe.skipIf(!available)('a weapon that blesses, on the shipped realm', () => {
  /*
   * The item this was reported from. It is the interesting case as well as the
   * reported one, because it carries **both** shapes: a bare `CastsSp` that
   * `use` invokes, and a `PercentSpell`/`CastsSp` pair that is a chance on hit
   * and that no command can trigger.
   */
  it('finds the bless on a shimmering longsword, and not its hit-proc', () => {
    const item = graph!.itemsNamed(['shimmering longsword'])['shimmering longsword'];
    expect(item, 'the shipped realm should index this weapon').toBeDefined();

    const invocation = itemInvocation(item!);
    expect(invocation).not.toBeNull();
    // 114 is `weapon major bless`; 170 is the proc, and must not be offered.
    expect(invocation!.spell).toBe(114);
    expect(chargeCapacity(item!)).toEqual({ kind: 'unlimited' });
  });

  /*
   * The spell it casts has to be one the realm can name and can time, because
   * `AutoInvoke` refuses anything without a duration: an item that casts a
   * fireball is not a blessing, and `use`-ing it at nothing spends a command
   * to be refused in the room.
   */
  it('and the spell it casts is a blessing the realm can time', () => {
    const spell = graph!.spellById(114);
    expect(spell).not.toBeNull();
    expect(spell!.name).toBe('weapon major bless');
    expect(spell!.duration).toBeGreaterThan(0);
  });

  /*
   * And what it costs. The server charges an item cast the spell's mana
   * (`Player.InitiateSpell`), and the wire agrees: `MA=21` became `MA=13`.
   */
  it('and the realm states the mana that cast takes', () => {
    expect(graph!.spellById(114)?.mana).toBe(8);
  });

  /* The Spells page's list, read from a pack holding the weapon wielded. */
  it('lists the wielded weapon as a choice, with its mana', () => {
    const pack = [{ ...wireItem('shimmering longsword'), equipped: true }];
    expect(invokeChoices(pack, graph!, () => null)).toEqual([
      {
        item: 'shimmering longsword',
        spell: 'weapon major bless',
        mana: 8,
        equipped: true,
        mustBeEquipped: true,
        // `FullPartyArea`: a bare `use` blesses the party in the room.
        party: true,
        charges: null
      }
    ]);
  });

  /*
   * A lasting spell aimed at a monster is offered by nothing: the nightblack
   * scythe casts `disease` (`Targets` 8) for ever, and `use` would aim it at
   * the room. The longsword above is the positive control.
   */
  it('does not list a weapon whose lasting spell is a curse', () => {
    const pack = [{ ...wireItem('nightblack scythe'), equipped: true }];
    expect(graph!.itemsNamed(['nightblack scythe'])['nightblack scythe']).toBeDefined();
    expect(invokeChoices(pack, graph!, () => null)).toEqual([]);
  });

  /*
   * `UseCount: -1` reaching the client at all is format 25. Before it the
   * column was dropped as "unlimited is not a count", which made *unlimited*
   * and *the realm says nothing* the same absence — and this whole feature
   * turns on telling those apart, because the refusal it makes is *only an
   * unlimited item*.
   */
  it('carries the realm’s unlimited through the conversion', () => {
    const item = graph!.itemsNamed(['shimmering longsword'])['shimmering longsword'];
    expect(item?.uses).toBe(-1);
  });

  /*
   * And the feature is worth having: the shipped realm holds a useful number
   * of these, not one. Asserted as a floor rather than an exact count, so
   * rebuilding from a newer database does not fail a test about behaviour.
   */
  it('is not a feature for one item', () => {
    /*
     * Counted off the file rather than through the graph, which exposes items
     * by *name* — the shape every consumer wants. This is a claim about the
     * shipped data rather than about the class, so it reads the data, exactly
     * as `abilities-realm.test.ts` does and for the reason stated there:
     * widening an API for a test is the wrong direction.
     */
    const body = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
    const header = JSON.parse(body.slice(0, body.indexOf('\n'))) as {
      items?: Array<{ ab?: Array<[number, number]>; uses?: number }>;
    };
    const found = (header.items ?? []).filter((row) => {
      const invocation = itemInvocation({ abilities: row.ab });
      return invocation !== null && row.uses === -1;
    });
    expect(found.length).toBeGreaterThanOrEqual(20);
  });
});

/**
 * And the other half of the same pair, on the same shipped realm.
 *
 * `Damage.others` was being handed every damage line the server printed with
 * no attacker in it, which for a character alone in a cave meant its own
 * weapon's proc (todo 02). The realm row is the only thing that can attribute
 * such a line, so what it says has to survive the conversion and the shipped
 * file — the same long data path `itemInvocation` needed proving, and a break
 * anywhere in it leaves the blow filed under the rest of the room again.
 */
describe.skipIf(!available)('a weapon that fires on a hit, on the shipped realm', () => {
  it('states the proc on the longsword, with the realm’s own percentage', () => {
    const item = graph!.itemsNamed(['shimmering longsword'])['shimmering longsword'];
    expect(item, 'the shipped realm should index this weapon').toBeDefined();
    expect(itemHitProcs(item!)).toEqual([{ spell: 170, chance: 40 }]);
  });

  /*
   * And the spell it fires is one whose numbers match what the wire carried:
   * `A shining spark strikes fierce cave worm for 3 damage!`, and 1, 2 and 3
   * are every figure the 538 recorded procs of 2026-09-06 printed.
   */
  it('and the spell it fires is the small one the spark line carried', () => {
    const spell = graph!.spellById(170);
    expect(spell).not.toBeNull();
    expect(spell!.power).toEqual([1, 3]);
  });

  /*
   * Worth having for more than one weapon. A floor rather than an exact count,
   * so rebuilding from a newer database does not fail a test about behaviour.
   */
  it('is not a feature for one item', () => {
    const body = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
    const header = JSON.parse(body.slice(0, body.indexOf('\n'))) as {
      items?: Array<{ ab?: Array<[number, number]> }>;
    };
    const found = (header.items ?? []).filter(
      (row) => itemHitProcs({ abilities: row.ab }).length > 0
    );
    expect(found.length).toBeGreaterThanOrEqual(20);
  });
});

/*
 * Format 63. Every recall token's use casts negate magic on the user, which a
 * cash run's blessings wait out; a weapon's bless takes nothing off.
 */
describe.skipIf(!available)('a use that takes every spell off, on the shipped realm', () => {
  it('is the token of Silvermere’s, and not the shimmering longsword’s', () => {
    const named = graph!.itemsNamed(['token of silvermere', 'shimmering longsword']);
    const spell = (id: number) => graph!.spellById(id);
    expect(useNegates(named['token of silvermere']!, spell)).toBe(true);
    expect(useNegates(named['shimmering longsword']!, spell)).toBe(false);
  });
});

/*
 * The items looked at on a clock for their uses (`asks.itemUsesMinutes`): the
 * seven tokens, kept at none left with a use that lands in a room. The potion
 * of levitation lands too and is destroyed at none, so carrying one says it
 * has its use.
 */
describe.skipIf(!available)('an item whose count decides a route, on the shipped realm', () => {
  it('is each of the seven tokens, and neither the potion nor a bless item', () => {
    const names = ['token of silvermere', 'potion of levitation', 'cloak of faith'];
    const named = graph!.itemsNamed(names);
    expect(names.map((name) => countDecidesAWay(named[name]!))).toEqual([true, false, false]);
    const towns = [
      'rhudaur',
      'khazarad',
      'the lost city',
      'arlysia',
      'port blackwater',
      'kingsport'
    ];
    const tokens = towns.map((town) => `token of ${town}`);
    const rows = graph!.itemsNamed(tokens);
    expect(tokens.filter((token) => !countDecidesAWay(rows[token]!))).toEqual([]);
  });
});
