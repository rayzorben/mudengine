import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoInvoke, type InvokeSources } from '../AutoInvoke';
import { CommandQueue } from '../CommandQueue';
import { EMPTY_CHARACTER, type CarriedItem, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';
import type { WorldItem, WorldSpell } from '../../../shared/world';
import type { SafetyDecision } from '../../../shared/automation';
import type { BlockType } from '../../../shared/blocks';
import { blockOf } from '../../../shared/__tests__/blocks';
import type { DecisionKind } from '../../../shared/decisionSettings';
import type { CastGate } from '../../../shared/spellcraft';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/*
 * The `shimmering longsword`, verbatim out of the shipped realm — the item this
 * was reported from. `[43, 114]` at slot 2 is the bless it can be asked for;
 * `[114, 40], [43, 170]` at slots 3 and 4 are a forty-per-cent chance on hit
 * that no command can trigger.
 */
const LONGSWORD: WorldItem = {
  id: 900,
  name: 'shimmering longsword',
  kind: 'weapon',
  uses: -1,
  abilities: [
    [28, 1],
    [86, 50],
    [43, 114],
    [114, 40],
    [43, 170],
    [135, 10]
  ]
};

/** `weapon major bless`, duration 60, 8 mana — the spell the longsword casts. */
const BLESS: WorldSpell = { id: 114, name: 'weapon major bless', mana: 8, duration: 60 };

/** Wielded, as the server requires of a weapon it is asked to use. */
const carried = (name: string, equipped = true): CarriedItem => ({
  ...wireItem(name),
  equipped
});

const named =
  (lookup: (name: string) => WorldItem | null): InvokeSources['itemsNamed'] =>
  (names) =>
    Object.fromEntries(names.map((name) => [name, lookup(name) ?? undefined]));

function state(over: Partial<CharacterState> = {}, items = [carried('shimmering longsword')]) {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game' as const,
    name: 'Festus',
    // A listed pack: an unlisted one is not an empty one, and this refuses on
    // that silence.
    inventory: { ...base.inventory, items, listedAt: 1_000 },
    ...over
  };
}

const sources = (over: Partial<InvokeSources> = {}): InvokeSources => ({
  itemsNamed: named((name) => (name === 'shimmering longsword' ? LONGSWORD : null)),
  spellById: (id) => (id === 114 ? BLESS : null),
  spellNamed: (name) => (name.trim().toLowerCase() === 'weapon major bless' ? BLESS : null),
  handsOf: () => 1,
  slotOf: () => null,
  selfDue: () => [],
  fightHere: () => false,
  swapGoes: () => true,
  charges: { usesLeft: () => null, lookOnce: () => undefined, used: () => undefined },
  ...over
});

let sent: string[];
/** The setting each sent command's decision files under, in send order. */
let kinds: (DecisionKind | undefined)[];
let queue: CommandQueue;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  kinds = [];
  queue = new CommandQueue(automation, {
    send: (command, intent) => {
      sent.push(command);
      kinds.push(intent.decision);
    }
  });
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const CHOSEN = ['shimmering longsword'];

const run = (over: Partial<InvokeSources> = {}, on = true, chosen = CHOSEN): AutoInvoke =>
  new AutoInvoke({ invokeItems: on, invokeWith: chosen }, true, queue, sources(over));

describe('asking a carried item for its blessing', () => {
  it('uses the weapon that can bless, when the bless is not up', () => {
    run().consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
    expect(kinds).toEqual(['invoke-item']);
  });

  it('does nothing when it was not asked to', () => {
    run({}, false).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /*
   * A cash run's token casts negate magic, which takes the blessing off
   * again, so nothing is used until it has landed; then the use goes.
   */
  it('uses nothing while a token that negates is next, and uses it once that is over', () => {
    const due = { negateDue: true };
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources(),
      undefined,
      undefined,
      undefined,
      {},
      due
    );
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    due.negateDue = false;
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  /*
   * The buff is up — under the spell's own name here, and under a candidate in
   * the test below. `You feel lucky!` is five spells, so a bless that landed as
   * one of the others is still up.
   */
  it('does not ask for a blessing that is already up', () => {
    run().consider(state({ buffs: [{ spell: 'weapon major bless', by: null, appliedAt: 0 }] }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  it('reads a buff held under one of its other names', () => {
    run().consider(
      state({
        buffs: [{ spell: 'chant', by: null, appliedAt: 0, candidates: ['weapon major bless'] }]
      })
    );
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /*
   * The refusal that costs something to get wrong. An item with three charges
   * spent on a buff is three charges somebody was saving — so the realm has to
   * *say* unlimited, and silence is not unlimited.
   */
  it('refuses an item with a limited number of uses', () => {
    const limited: WorldItem = { ...LONGSWORD, uses: 3 };
    run({ itemsNamed: named(() => limited) }).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  it('refuses an item the realm says nothing about', () => {
    const silent: WorldItem = { id: 1, name: 'shimmering longsword', abilities: [[43, 114]] };
    run({ itemsNamed: named(() => silent) }).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /* A spell with no duration is not a blessing; `use`-ing it spends a command
     to be refused, in the room. */
  it('refuses a spell that is not a blessing', () => {
    run({ spellById: () => ({ id: 114, name: 'fireball' }) }).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /* A chance-on-hit proc is not something any command can trigger. */
  it('refuses an item whose only spell is a proc', () => {
    const proc: WorldItem = {
      id: 2,
      name: 'shimmering longsword',
      uses: -1,
      abilities: [
        [114, 40],
        [43, 170]
      ]
    };
    run({ itemsNamed: named(() => proc) }).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /* A `use` spends the round the way a cast does. */
  it('does not spend a round in a fight', () => {
    run().consider(state({ inCombat: true }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /*
   * An unlisted pack is not an empty one — the router and `AutoKeys` refuse on
   * the same silence rather than asking for items nobody has read.
   */
  it('waits for the pack to have been read', () => {
    const base = state();
    run().consider({ ...base, inventory: { ...base.inventory, listedAt: null } });
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  it('says nothing about an item the realm does not know', () => {
    run().consider(state({}, [carried('rusty spoon')]));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /*
   * One per state change. Two `use` commands in a breath is two rounds spent,
   * and the second buff is still there to ask for on the next status line.
   */
  it('asks for one at a time', () => {
    const second: WorldItem = { ...LONGSWORD, id: 901, name: 'black flail', kind: 'misc' };
    const both = sources({
      itemsNamed: named((name) =>
        name === 'shimmering longsword' ? LONGSWORD : name === 'black flail' ? second : null
      )
    });
    const chosen = { invokeItems: true, invokeWith: ['shimmering longsword', 'black flail'] };
    new AutoInvoke(chosen, true, queue, both).consider(
      state({}, [carried('shimmering longsword'), carried('black flail', false)])
    );
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  /* The todo's case: several weapons that bless, and only the chosen one used. */
  it('uses only the items chosen', () => {
    run({}, true, []).consider(state());
    run({}, true, ['black flail']).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    run({}, true, ['Shimmering Longsword']).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  /*
   * `You do not have shimmering longsword equipped.` (`UseCommand.cs`), so a
   * bless weapon in the pack is wielded for the `use` and the fighting weapon
   * put back (todo 42).
   */
  it('wields a bless weapon from the pack and puts the fighting weapon back', () => {
    run().consider(
      state({}, [
        { ...carried('broadsword'), slot: 'Weapon Hand' },
        carried('shimmering longsword', false)
      ])
    );
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([
      'wear shimmering longsword',
      'use shimmering longsword',
      'wear broadsword'
    ]);
  });

  /*
   * Bless armour in the pack (the engraved warhorn, 2026-11-18): worn over
   * what is in its slot, used, and that item worn again. `wear` takes the old
   * item off itself where the slot has one place (`EquipCommand.Execute`).
   */
  describe('bless armour in the pack', () => {
    const HORN: WorldItem = { ...LONGSWORD, name: 'engraved warhorn', kind: 'armour' };
    const horn = (
      slots: Record<string, string>,
      over: Partial<InvokeSources> = {},
      gate?: CastGate
    ): AutoInvoke =>
      new AutoInvoke(
        { invokeItems: true, invokeWith: ['engraved warhorn'] },
        true,
        queue,
        sources({ itemsNamed: named(() => HORN), slotOf: (name) => slots[name] ?? null, ...over }),
        gate
      );

    it('wears it, uses it and wears what was in its slot again', () => {
      horn({ 'engraved warhorn': 'Worn', 'onyx emblem': 'Worn', 'star helm': 'Head' }).consider(
        state({}, [
          carried('star helm'),
          carried('onyx emblem'),
          carried('engraved warhorn', false)
        ])
      );
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['wear engraved warhorn', 'use engraved warhorn', 'wear onyx emblem']);
    });

    it('wears it into an empty slot and leaves it on', () => {
      horn({ 'engraved warhorn': 'Worn', 'star helm': 'Head' }).consider(
        state({}, [carried('star helm'), carried('engraved warhorn', false)])
      );
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['wear engraved warhorn', 'use engraved warhorn']);
    });

    /* Two rings on: `wear` would take off the first place, which the inventory does not name. */
    it('takes one of two rings off by name and puts it back in the same place', () => {
      horn({ 'engraved warhorn': 'Finger', 'gold ring': 'Finger', 'jade ring': 'Finger' }).consider(
        state({}, [carried('gold ring'), carried('jade ring'), carried('engraved warhorn', false)])
      );
      vi.advanceTimersByTime(200);
      expect(sent).toEqual([
        'remove gold ring',
        'wear engraved warhorn',
        'use engraved warhorn',
        'remove engraved warhorn',
        'wear gold ring'
      ]);
    });

    /* A worn item whose slot nobody knows could be the one `wear` takes off. */
    it('sends nothing while its slot or a worn item slot is unknown', () => {
      const pack = [carried('onyx emblem'), carried('engraved warhorn', false)];
      horn({ 'onyx emblem': 'Worn' }).consider(state({}, pack));
      horn({ 'engraved warhorn': 'Worn' }).consider(state({}, pack));
      vi.advanceTimersByTime(200);
      expect(sent).toEqual([]);
    });

    /* The hand is not this swap's: a fight asking for it gets nothing and drops nothing. */
    it('finishes when a fight takes the weapon hand', () => {
      const invoke = horn({ 'engraved warhorn': 'Worn', 'onyx emblem': 'Worn' });
      invoke.consider(state({}, [carried('onyx emblem'), carried('engraved warhorn', false)]));
      expect(invoke.yieldHand()).toBeNull();
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['wear engraved warhorn', 'use engraved warhorn', 'wear onyx emblem']);
    });

    /*
     * Festus, 2026-12-23: the server wears nothing in the off-hand under a
     * two-hander, nor readies a two-hander with the cross worn.
     */
    describe('for the off-hand, under a two-handed weapon', () => {
      const slots = { 'engraved warhorn': 'Off-Hand', greataxe: 'Weapon Hand' };
      const twoHander: Partial<InvokeSources> = {
        handsOf: (name) => (name === 'greataxe' ? 2 : null)
      };
      const pack = [
        { ...carried('greataxe'), slot: 'Weapon Hand' },
        carried('engraved warhorn', false)
      ];

      it('takes the weapon off for the use and wields it again', () => {
        const invoke = horn(slots, twoHander);
        expect(invoke.due(state({}, pack))).toHaveLength(1);
        invoke.consider(state({}, pack));
        vi.advanceTimersByTime(200);
        expect(sent).toEqual([
          'remove greataxe',
          'wear engraved warhorn',
          'use engraved warhorn',
          'remove engraved warhorn',
          'wear greataxe'
        ]);
        // A walk waiting for its light waits for the weapon too (`LightBlessing`).
        expect(invoke.due(state({}, pack))).toHaveLength(1);
        invoke.consider(state({}, pack));
        expect(invoke.due(state({}, pack))).toEqual([]);
      });

      it('leaves a one-handed weapon in hand', () => {
        horn(slots, { handsOf: () => 1 }).consider(state({}, pack));
        vi.advanceTimersByTime(200);
        expect(sent).toEqual(['wear engraved warhorn', 'use engraved warhorn']);
      });

      it('finishes when a fight wants the hand, and says the weapon is awaited until it is back', () => {
        const invoke = horn(slots, twoHander);
        const axeOff = state({}, [carried('greataxe', false), carried('engraved warhorn')]);
        const awaited = { back: 'greataxe', bless: 'engraved warhorn' };
        expect(invoke.weaponAwaited(axeOff)).toBeNull();
        invoke.consider(state({}, pack));
        expect(invoke.weaponAwaited(axeOff)).toEqual(awaited);
        expect(invoke.yieldHand()).toBeNull();
        vi.advanceTimersByTime(200);
        expect(sent.at(-1)).toBe('wear greataxe');
        // Sent and not read yet; then the line that has it back, before `consider` sees that line.
        expect(invoke.weaponAwaited(axeOff)).toEqual(awaited);
        expect(invoke.weaponAwaited(state({}, pack))).toBeNull();
      });

      /*
       * Festus, 2026-12-24 17:16:05: the gate says no in the middle of a chunk,
       * and the `use` was dropped between the cross's `wear` and `remove`.
       */
      it('sends the use whatever the cast gate says once the weapon is off', () => {
        let open = true;
        queue.dispose();
        queue = new CommandQueue(
          { ...automation, pacing: { window: 1, minGapMs: 0, ackTimeoutMs: 1000 } },
          { send: (command) => sent.push(command) }
        );
        const gate = { mayCast: () => open, noteCast: vi.fn(), noteFumbled: vi.fn() };
        const invoke = horn(slots, twoHander, gate);
        invoke.consider(state({}, pack));
        expect(sent).toEqual(['remove greataxe']);
        open = false;
        vi.advanceTimersByTime(10_000);
        expect(sent).toEqual([
          'remove greataxe',
          'wear engraved warhorn',
          'use engraved warhorn',
          'remove engraved warhorn',
          'wear greataxe'
        ]);
      });

      it('starts only in the off-round, and asks again in the next', () => {
        let offRound = false;
        const invoke = horn(slots, { ...twoHander, swapGoes: () => offRound });
        invoke.consider(state({}, pack));
        vi.advanceTimersByTime(200);
        expect(sent).toEqual([]);
        offRound = true;
        invoke.consider(state({}, pack));
        vi.advanceTimersByTime(200);
        expect(sent).toHaveLength(5);
      });

      /* The round's cast already spent, or the roll failed: the whole swap again, well inside `blessRetryMs`. */
      it.each(['spell-refused', 'spell-failed'] as const)(
        'swaps again next round when the use is answered with %s',
        (answer) => {
          const invoke = horn(slots, twoHander);
          invoke.consider(state({}, pack));
          vi.advanceTimersByTime(200);
          expect(sent).toHaveLength(5);
          invoke.consider(state({}, pack));
          vi.advanceTimersByTime(200);
          expect(sent).toHaveLength(5);
          invoke.onBlock(blockOf(answer, '', { spell: 'weapon major bless' }, 0), state({}, pack));
          invoke.consider(state({}, pack));
          // No prompt answers here, so the full window waits out `ackTimeoutMs`.
          vi.advanceTimersByTime(2000);
          expect(sent).toHaveLength(10);
          expect(sent[7]).toBe('use engraved warhorn');
        }
      );

      /* One command a prompt, so the fight comes with only the `remove` gone. */
      it('finishes the whole swap when a fight comes after the weapon is off', () => {
        let fighting = false;
        queue.dispose();
        queue = new CommandQueue(
          { ...automation, pacing: { window: 1, minGapMs: 0, ackTimeoutMs: 1000 } },
          { send: (command) => sent.push(command) }
        );
        const invoke = horn(slots, { ...twoHander, fightHere: () => fighting });
        invoke.consider(state({}, pack));
        expect(sent).toEqual(['remove greataxe']);
        fighting = true;
        vi.advanceTimersByTime(10_000);
        expect(sent).toEqual([
          'remove greataxe',
          'wear engraved warhorn',
          'use engraved warhorn',
          'remove engraved warhorn',
          'wear greataxe'
        ]);
      });

      it('says when the character leaves the realm with the weapon off', () => {
        const notices: string[] = [];
        const invoke = new AutoInvoke(
          { invokeItems: true, invokeWith: ['engraved warhorn'] },
          true,
          queue,
          sources({
            ...twoHander,
            itemsNamed: named(() => HORN),
            slotOf: (name) => (name === 'greataxe' ? 'Weapon Hand' : 'Off-Hand')
          }),
          undefined,
          undefined,
          undefined,
          { notice: (message) => notices.push(message) }
        );
        invoke.reset();
        expect(notices).toEqual([]);
        invoke.consider(state({}, pack));
        expect(sent[0]).toBe('remove greataxe');
        invoke.reset();
        expect(notices).toEqual([
          'greataxe may not be back on: you left the realm while engraved warhorn was being used.'
        ]);
      });
    });

    it('says when the old item is not back on', () => {
      const notices: string[] = [];
      const invoke = new AutoInvoke(
        { invokeItems: true, invokeWith: ['engraved warhorn'] },
        true,
        queue,
        sources({
          itemsNamed: named(() => HORN),
          slotOf: () => 'Worn'
        }),
        undefined,
        undefined,
        undefined,
        { notice: (message) => notices.push(message) }
      );
      invoke.consider(state({}, [carried('onyx emblem'), carried('engraved warhorn', false)]));
      vi.advanceTimersByTime(200);
      expect(sent).toHaveLength(3);
      const hornOn = [carried('onyx emblem', false), carried('engraved warhorn')];
      vi.advanceTimersByTime(60_000);
      invoke.consider(state({}, hornOn));
      invoke.consider(state({}, hornOn));
      expect(notices).toEqual(['onyx emblem is not back on after using engraved warhorn.']);
    });

    /*
     * A cursed ring's `remove` is refused, so `wear` takes off the ring in
     * the first place, which can be the other one. Both rings are watched.
     */
    it('says when the other ring of two is the one left off', () => {
      const notices: string[] = [];
      const invoke = new AutoInvoke(
        { invokeItems: true, invokeWith: ['engraved warhorn'] },
        true,
        queue,
        sources({ itemsNamed: named(() => HORN), slotOf: () => 'Finger' }),
        undefined,
        undefined,
        undefined,
        { notice: (message) => notices.push(message) }
      );
      const rings = (jade: boolean): CarriedItem[] => [
        carried('gold ring'),
        carried('jade ring', jade),
        carried('engraved warhorn', false)
      ];
      invoke.consider(state({}, rings(true)));
      vi.advanceTimersByTime(200);
      expect(sent).toHaveLength(5);
      vi.advanceTimersByTime(60_000);
      invoke.consider(state({}, rings(false)));
      expect(notices).toEqual(['jade ring is not back on after using engraved warhorn.']);
    });
  });

  /* Never mid-fight: `use` and `wear` both break combat. */
  it('does not start a swap in a fight', () => {
    run().consider(state({ inCombat: true }, [carried('shimmering longsword', false)]));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  /* An `aa` unanswered is not yet a fight on the status line, but it is one. */
  it('does not start a swap into a fight asked for', () => {
    const pack = [
      { ...carried('broadsword'), slot: 'Weapon Hand' },
      carried('shimmering longsword', false)
    ];
    run({ fightHere: () => true }).consider(state({}, pack));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    // Positive control: the same pack with no fight asked for swaps.
    run().consider(state({}, pack));
    vi.advanceTimersByTime(200);
    expect(sent).toHaveLength(3);
  });

  /* A bless weapon went straight into the hand, and one of two rings: each `use` goes as the cross's does. */
  it.each([
    {
      shape: 'a bless weapon',
      pack: [{ ...carried('broadsword'), slot: 'Weapon Hand' }],
      slot: null,
      expected: ['wear shimmering longsword', 'use shimmering longsword', 'wear broadsword']
    },
    {
      shape: 'one of two rings',
      pack: [carried('gold ring'), carried('jade ring')],
      slot: 'Finger',
      expected: [
        'remove gold ring',
        'wear shimmering longsword',
        'use shimmering longsword',
        'remove shimmering longsword',
        'wear gold ring'
      ]
    }
  ])('finishes the swap of $shape with a fight come and the gate shut', (each) => {
    let shut = false;
    queue.dispose();
    queue = new CommandQueue(
      { ...automation, pacing: { window: 1, minGapMs: 0, ackTimeoutMs: 1000 } },
      { send: (command) => sent.push(command) }
    );
    const kind = each.slot === null ? 'weapon' : 'armour';
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources({
        itemsNamed: named(() => ({ ...LONGSWORD, kind })),
        slotOf: () => each.slot,
        fightHere: () => shut
      }),
      { mayCast: () => !shut, noteCast: vi.fn(), noteFumbled: vi.fn() }
    );
    invoke.consider(state({}, [...each.pack, carried('shimmering longsword', false)]));
    expect(sent).toEqual(each.expected.slice(0, 1));
    shut = true;
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual(each.expected);
  });

  /*
   * A reach weapon for a fight takes the hand mid-swap (`EquipmentManager.wieldFor`):
   * the watch ends and the fighting weapon is handed over, said by that module.
   */
  it('hands the fighting weapon over to a fight mid-swap', () => {
    const notices: string[] = [];
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources(),
      undefined,
      undefined,
      undefined,
      { notice: (message) => notices.push(message) }
    );
    // Positive control: nothing started, so there is nothing to hand over.
    expect(invoke.yieldHand()).toBeNull();
    invoke.consider(
      state({}, [
        { ...carried('broadsword'), slot: 'Weapon Hand' },
        carried('shimmering longsword', false)
      ])
    );
    expect(sent).toHaveLength(3);
    expect(invoke.yieldHand()).toBe('broadsword');
    vi.advanceTimersByTime(60_000);
    invoke.consider(
      state({ inCombat: true }, [
        carried('broadsword', false),
        { ...carried('golden pike'), slot: 'Weapon Hand' }
      ])
    );
    expect(notices).toEqual([]);
  });

  /* A gear set's or a reach weapon's `wear` still waiting: the hand is not settled. */
  it('waits for another wear in the queue before swapping', () => {
    const pack = [
      { ...carried('broadsword'), slot: 'Weapon Hand' },
      carried('shimmering longsword', false)
    ];
    // The window full, so the `wear` waits.
    const looks = Array.from({ length: 20 }, (_, index) => `l ${index}`);
    for (const command of [...looks, 'wear club'])
      queue.enqueue({ command, priority: 'probe', coalesceKey: command, reason: 'test' });
    expect(queue.queued((intent) => intent.command === 'wear club')).toBe(true);
    run().consider(state({}, pack));
    expect(queue.queued((intent) => intent.command === 'wear shimmering longsword')).toBe(false);
    // Positive control: the same pack once nothing else waits.
    queue.clear();
    run().consider(state({}, pack));
    expect(sent).toContain('wear shimmering longsword');
  });

  /*
   * Festus on OCI, 2026-12-03 20:04:35: `i` and a step filled the window, so
   * `wear large silvery cross` waited, and the `use` and `wear golden chalice`
   * behind it were dropped before it went. The cross stayed on.
   */
  const behindAnI = (): CarriedItem[] => {
    queue.dispose();
    queue = new CommandQueue(
      { ...automation, pacing: { ...automation.pacing, window: 1 } },
      { send: (command) => sent.push(command) }
    );
    queue.enqueue({ command: 'i', priority: 'probe' });
    expect(sent).toEqual(['i']);
    return [
      { ...carried('broadsword'), slot: 'Weapon Hand' },
      carried('shimmering longsword', false)
    ];
  };

  it('puts the old item back when the first command waited behind a full window', () => {
    const pack = behindAnI();
    run().consider(state({}, pack));
    vi.advanceTimersByTime(200);
    // Nothing of the swap goes while the `i` is unanswered.
    expect(sent).toEqual(['i']);
    for (let prompt = 0; prompt < 3; prompt += 1) {
      queue.notePrompt();
      vi.advanceTimersByTime(200);
    }
    expect(sent).toEqual([
      'i',
      'wear shimmering longsword',
      'use shimmering longsword',
      'wear broadsword'
    ]);
  });

  /* A fight asked for while the first command waits drops the whole swap, the put-back included. */
  it('drops the whole swap when a fight comes before its first command goes', () => {
    const pack = behindAnI();
    let fight = false;
    run({ fightHere: () => fight }).consider(state({}, pack));
    // Positive control: the swap is queued behind the `i`.
    expect(queue.queued((intent) => intent.command === 'wear broadsword')).toBe(true);
    fight = true;
    for (let prompt = 0; prompt < 3; prompt += 1) {
      queue.notePrompt();
      vi.advanceTimersByTime(200);
    }
    expect(sent).toEqual(['i']);
  });

  /* A swap the queue dropped before anything went is forgotten, and asked again. */

  it('asks again once the queue has dropped a swap that never started', () => {
    let open = false;
    const gate = { mayCast: () => open, noteCast: vi.fn(), noteFumbled: vi.fn() };
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources(),
      gate
    );
    const pack = [
      { ...carried('broadsword'), slot: 'Weapon Hand' },
      carried('shimmering longsword', false)
    ];
    invoke.consider(state({}, pack));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    open = true;
    invoke.consider(state({}, pack));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([
      'wear shimmering longsword',
      'use shimmering longsword',
      'wear broadsword'
    ]);
  });

  /*
   * The swap-back failed: the fighting weapon is not in hand once its `wear`
   * went and `swapBackMs` passed. Said once. The positive control is the
   * same swap with the weapon back, which says nothing.
   */
  it('says when the fighting weapon is not back in hand', () => {
    const notices: string[] = [];
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources(),
      undefined,
      undefined,
      undefined,
      { notice: (message) => notices.push(message) }
    );
    const sword = { ...carried('broadsword'), slot: 'Weapon Hand' };
    invoke.consider(state({}, [sword, carried('shimmering longsword', false)]));
    vi.advanceTimersByTime(200);
    expect(sent).toHaveLength(3);
    const blessInHand = [
      { ...carried('broadsword', false) },
      { ...carried('shimmering longsword'), slot: 'Weapon Hand' }
    ];
    invoke.consider(state({}, blessInHand));
    expect(notices).toEqual([]);
    vi.advanceTimersByTime(60_000);
    invoke.consider(state({}, blessInHand));
    invoke.consider(state({}, blessInHand));
    expect(notices).toHaveLength(1);
  });

  it('says nothing when the fighting weapon is back', () => {
    const notices: string[] = [];
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources(),
      undefined,
      undefined,
      undefined,
      { notice: (message) => notices.push(message) }
    );
    const sword = { ...carried('broadsword'), slot: 'Weapon Hand' };
    const pack = [sword, carried('shimmering longsword', false)];
    invoke.consider(state({}, pack));
    vi.advanceTimersByTime(200);
    expect(sent).toHaveLength(3);
    invoke.consider(
      state({ buffs: [{ spell: 'weapon major bless', by: null, appliedAt: 0 }] }, pack)
    );
    vi.advanceTimersByTime(60_000);
    invoke.consider(state({ inCombat: true }, pack));
    expect(notices).toEqual([]);
  });

  /*
   * An item cast costs the spell's mana: `MA=21` became `MA=13` on festus's
   * `use shimmering longsword`, and short of it the server answers `You do not
   * have enough mana to cast that spell.`
   */
  it('waits for the mana the spell costs', () => {
    const base = state();
    const invoke = run();
    invoke.consider({ ...base, vitals: { ...base.vitals, mana: 7, manaMax: 21 } });
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    invoke.consider({ ...base, vitals: { ...base.vitals, mana: 8, manaMax: 21 } });
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  /* A `use` spends the round's magic energy like a cast does. */
  it('holds for the round when a cast has already gone', () => {
    const held = { mayCast: vi.fn(() => false), noteCast: vi.fn(), noteFumbled: vi.fn() };
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources(),
      held
    );
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(held.mayCast).toHaveBeenCalledWith('weapon major bless');
    expect(sent).toEqual([]);
    expect(held.noteCast).not.toHaveBeenCalled();
  });

  /*
   * And it is not re-sent on every status line. The buff landing is what
   * actually stops it — the spell's onset reaches `state.buffs` through the
   * message table — and this is the floor under a `use` the server swallowed.
   */
  it('does not ask again on the next state change', () => {
    const invoke = run();
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  /* Todo 41: Auto Choose Blessings' items stand in for the hand list where it has chosen. */
  it('uses the items Auto Choose Blessings picked, else the ticked ones', () => {
    const picked = (items: readonly string[] | null) =>
      new AutoInvoke(
        { invokeItems: true, invokeWith: [] },
        true,
        queue,
        sources(),
        undefined,
        undefined,
        { chosenItems: () => items }
      );
    picked(null).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    picked(CHOSEN).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  /* Todo 42: the chooser priced the swap and picked the weapon in the pack. */
  it('swaps to a picked weapon in the pack', () => {
    new AutoInvoke(
      { invokeItems: false, invokeWith: [] },
      true,
      queue,
      sources(),
      undefined,
      undefined,
      { chosenItems: () => CHOSEN }
    ).consider(
      state({}, [
        { ...carried('broadsword'), slot: 'Weapon Hand' },
        carried('shimmering longsword', false)
      ])
    );
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([
      'wear shimmering longsword',
      'use shimmering longsword',
      'wear broadsword'
    ]);
  });

  /* Todo 41: the switch is for the hand list; a picked item would otherwise go unused. */
  it('uses a picked item with the hand list switched off, and not the hand list', () => {
    const listOff = (items: readonly string[] | null) =>
      new AutoInvoke(
        { invokeItems: false, invokeWith: CHOSEN },
        true,
        queue,
        sources(),
        undefined,
        undefined,
        { chosenItems: () => items }
      );
    listOff(null).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    listOff(CHOSEN).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  /*
   * `RemovesSpell` is applied on the cast and one way (`Spell.cs`). Zeal's
   * cast takes the warhorn's blast off; the blast used after zeal stays up
   * beside it (Festus, 2026-11-18: held while zeal was up, never used).
   */
  describe('a blessing that takes the item spell off', () => {
    const zeal: WorldSpell = { id: 304, name: 'zeal', duration: 10, abilities: [[122, 114]] };
    const over: Partial<InvokeSources> = {
      spellNamed: (name) => (name === 'zeal' ? zeal : name === 'weapon major bless' ? BLESS : null)
    };
    const zealUp = { buffs: [{ spell: 'zeal', by: null, appliedAt: 0 }] };
    it('uses the item while that blessing is up', () => {
      run(over).consider(state(zealUp));
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['use shimmering longsword']);
    });

    it('waits while that blessing is about to be cast, for one retry window at most', () => {
      // Positive control: nothing about to be cast, and the item is used.
      run(over).consider(state());
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['use shimmering longsword']);
      sent.length = 0;
      const waiting = run({ ...over, selfDue: () => ['zeal'] });
      waiting.consider(state());
      vi.advanceTimersByTime(200);
      expect(sent).toEqual([]);
      // Zeal never came up: the item is not held for the session.
      vi.advanceTimersByTime(60_000);
      waiting.consider(state());
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['use shimmering longsword']);
    });

    it('does not wait for a blessing about to be cast that leaves its spell alone', () => {
      run({ ...over, selfDue: () => ['chant'] }).consider(state());
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['use shimmering longsword']);
    });

    it('leaves a blessing up that the item spell would take off', () => {
      const strips: Partial<InvokeSources> = {
        ...over,
        spellById: (id) => (id === 114 ? { ...BLESS, abilities: [[122, 304]] } : null)
      };
      // Positive control: another blessing up, and the item is used.
      run(strips).consider(state({ buffs: [{ spell: 'chant', by: null, appliedAt: 0 }] }));
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['use shimmering longsword']);
      sent.length = 0;
      run(strips).consider(state(zealUp));
      vi.advanceTimersByTime(200);
      expect(sent).toEqual([]);
    });
  });
});

/*
 * The server's answer to a `use` (todo 43). The sentences are `UseCommand.cs`
 * and `Player.InitiateSpell` / `TryInvokeSpell`; none is captured yet.
 */
describe('reading the answer to a use', () => {
  const answer = (type: BlockType, groups: Record<string, string> = {}) =>
    blockOf(type, '', groups, Date.now());

  /** Sends one `use`, answers it, and asks again a round later. */
  function answered(
    type: BlockType,
    groups: Record<string, string> = {},
    over: Partial<InvokeSources> = {}
  ) {
    const decided: SafetyDecision[] = [];
    const invoke = new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources(over),
      undefined,
      undefined,
      undefined,
      { decided: (decision) => decided.push(decision) }
    );
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
    invoke.onBlock(answer(type, groups), state());
    vi.advanceTimersByTime(5_000);
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    return { invoke, decided };
  }

  // The positive control for every hold below: unanswered, the floor holds it.
  it('waits out the retry floor when nothing answers', () => {
    answered('room-name');
    expect(sent).toEqual(['use shimmering longsword']);
  });

  it('uses it again next round after a failed roll', () => {
    const { decided } = answered('spell-failed', { spell: 'weapon major bless' });
    expect(sent).toEqual(['use shimmering longsword', 'use shimmering longsword']);
    expect(decided).toEqual([]);
  });

  it('reads nothing after the use has landed', () => {
    const { invoke } = answered('spell-onset');
    invoke.onBlock(answer('spell-short-of-mana'), state());
    vi.advanceTimersByTime(30_000);
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword', 'use shimmering longsword']);
  });

  it('does not take another spell failing for its own', () => {
    answered('spell-failed', { spell: 'bless' });
    expect(sent).toEqual(['use shimmering longsword']);
  });

  it('uses it again next round when the round was already spent', () => {
    answered('spell-refused');
    expect(sent).toEqual(['use shimmering longsword', 'use shimmering longsword']);
  });

  /*
   * The shimmering greatsword casts weapon major bless and then silvery mace;
   * the second is refused every time, so the refusal says nothing of the bless.
   */
  it('reads no spent round off an item that casts several spells', () => {
    const greatsword: WorldItem = {
      ...LONGSWORD,
      abilities: [
        [43, 114],
        [114, 40],
        [135, 20],
        [43, 170]
      ]
    };
    answered('spell-refused', {}, { itemsNamed: named(() => greatsword) });
    expect(sent).toEqual(['use shimmering longsword']);
  });

  it('holds the item and says so when the mana is short, until it rises', () => {
    const { invoke, decided } = answered('spell-short-of-mana');
    expect(sent).toEqual(['use shimmering longsword']);
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ action: 'use', acted: false });
    const base = state();
    invoke.consider({ ...base, vitals: { ...base.vitals, mana: (base.vitals.mana ?? 0) + 10 } });
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword', 'use shimmering longsword']);
  });

  it('holds a weapon refused as not equipped until the pack is listed again', () => {
    const { invoke, decided } = answered('item-not-equipped', { item: 'shimmering longsword' });
    expect(sent).toEqual(['use shimmering longsword']);
    expect(decided).toHaveLength(1);
    const base = state();
    invoke.consider({ ...base, inventory: { ...base.inventory, listedAt: 2_000 } });
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword', 'use shimmering longsword']);
  });

  it('holds an item the server says is used up for the session', () => {
    const { invoke, decided } = answered('item-used-up', { item: 'shimmering longsword' });
    expect(decided).toHaveLength(1);
    const base = state();
    invoke.consider({ ...base, inventory: { ...base.inventory, listedAt: 2_000 } });
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });
});

/*
 * A charged item kept at none and recharged at the new day (todo 44), as
 * gmud.zip's cloak of faith is: 3 uses, 3 back at each cleanup.
 */
describe('a charged bless item whose uses come back', () => {
  const RENEWING: WorldItem = {
    ...LONGSWORD,
    uses: 3,
    retains: true,
    abilities: [[121, 3], ...(LONGSWORD.abilities ?? [])]
  };
  const ledger = (left: number | null) => {
    const asked = { looks: [] as string[], used: [] as string[], left };
    const charges: InvokeSources['charges'] = {
      usesLeft: () => asked.left,
      lookOnce: (item) => void asked.looks.push(item),
      used: (item) => void asked.used.push(item)
    };
    return { asked, charges };
  };
  const make = (charges: InvokeSources['charges'], decided: SafetyDecision[] = []) =>
    new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources({ itemsNamed: named(() => RENEWING), charges }),
      undefined,
      undefined,
      undefined,
      { decided: (decision) => decided.push(decision) }
    );

  it('looks at it once while its uses are unknown, and uses it', () => {
    const { asked, charges } = ledger(null);
    make(charges).consider(state());
    vi.advanceTimersByTime(200);
    expect(asked.looks).toEqual(['shimmering longsword']);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  it('leaves it at none left until the ledger says the uses are back, said once', () => {
    const { asked, charges } = ledger(0);
    const decided: SafetyDecision[] = [];
    const invoke = make(charges, decided);
    invoke.consider(state());
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    expect(decided).toHaveLength(1);
    // The positive control: the new day gives the uses back.
    asked.left = 3;
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword']);
  });

  it('counts a landed use on the ledger', () => {
    const { asked, charges } = ledger(2);
    const invoke = make(charges);
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    invoke.onBlock(blockOf('spell-onset', '', {}, Date.now()), state());
    expect(asked.used).toEqual(['shimmering longsword']);
  });

  it('says it is used up for the day, and holds it only by the count', () => {
    const { asked, charges } = ledger(1);
    const decided: SafetyDecision[] = [];
    const invoke = make(charges, decided);
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    invoke.onBlock(
      blockOf('item-used-up', '', { item: 'shimmering longsword' }, Date.now()),
      state()
    );
    expect(decided).toHaveLength(1);
    asked.left = 3;
    vi.advanceTimersByTime(5_000);
    invoke.consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['use shimmering longsword', 'use shimmering longsword']);
  });

  it('refuses a charged item that is destroyed at its last use', () => {
    const { charges } = ledger(3);
    new AutoInvoke(
      { invokeItems: true, invokeWith: CHOSEN },
      true,
      queue,
      sources({ itemsNamed: named(() => ({ ...RENEWING, retains: undefined })), charges })
    ).consider(state());
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });
});
