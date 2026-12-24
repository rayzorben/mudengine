import { describe, expect, it } from 'vitest';

import {
  canRestore,
  displacedBy,
  dropAllPlan,
  kitFor,
  NO_PLACE,
  offRoundPlan,
  overlayFor,
  swapPlan,
  wearPlan,
  equip,
  equipAllPlan,
  equipBlock,
  equipVerdict,
  heldWeapon,
  GEAR_ACTIONS,
  isWearable,
  learnLoadout,
  restorePlan,
  unequip,
  UNKNOWN_WEARER,
  weaponHeavy,
  wornBefore,
  type EquipRestrictions,
  type GearSet,
  type GearSituation,
  type Loadout,
  type TakenOff,
  type Wearer
} from '../gear';
import { OFF_HAND, WEAPON_HAND } from '../items';
import type { CarriedItem } from '../character';
import { wireItem } from '../entities';
import type { UiLookup } from '../i18n';

const NOW = 1_700_000_000_000;

function carried(over: Partial<CarriedItem> & { name: string }): CarriedItem {
  return { ...wireItem(over.name), ...over };
}

/** Everything worn is a fact only a listing states; everything else is in the pack. */
const worn = (name: string, slot: string): CarriedItem => carried({ name, slot, equipped: true });

describe('learning what is in each slot', () => {
  it('records a listing worn items against their slots', () => {
    const after = learnLoadout([], [worn('padded helm', 'Head'), carried({ name: 'rope' })], NOW);
    expect(after).toEqual([{ slot: 'Head', item: 'padded helm', at: NOW, locked: null }]);
  });

  /*
   * Both halves are required. `equipped` with no slot is an item in use
   * somewhere no listing has named, and filing it under a slot word the client
   * does not have would invent the one thing this must not.
   */
  it('does not file something worn in a slot nothing has named', () => {
    expect(learnLoadout([], [carried({ name: 'torch', equipped: true })], NOW)).toEqual([]);
  });

  /*
   * The whole point: a slot is never emptied by an item coming off. Dying takes
   * everything off, and a loadout that forgot at that moment would forget
   * exactly when it is wanted.
   */
  it('keeps a slot after the item in it comes off', () => {
    const held = learnLoadout([], [worn('padded helm', 'Head')], NOW);
    const after = learnLoadout(held, [carried({ name: 'padded helm' })], NOW + 1000);
    expect(after).toBe(held);
  });

  /* Swapping a helm by hand re-teaches the loadout, with no second gesture. */
  it('replaces a slot when something else goes into it', () => {
    const held = learnLoadout([], [worn('padded helm', 'Head')], NOW);
    const after = learnLoadout(held, [worn('iron helm', 'Head')], NOW + 1000);
    expect(after).toEqual([{ slot: 'Head', item: 'iron helm', at: NOW + 1000, locked: null }]);
  });

  // `(Two handed)` is the weapon hand, so the trident replaces the mace.
  it('replaces the weapon hand with a two-hander', () => {
    const held = learnLoadout([], [worn('platinum mace', WEAPON_HAND)], NOW);
    const after = learnLoadout(held, [worn('dragontooth trident', 'Two handed')], NOW + 1000);
    expect(after).toEqual([
      { slot: 'Two handed', item: 'dragontooth trident', at: NOW + 1000, locked: null }
    ]);
  });

  /* A listing restates every slot on every `i`; writing the file for one that
     said the same kit is a disk touched for nothing. */
  it('returns what it was handed when nothing moved', () => {
    const held = learnLoadout([], [worn('padded helm', 'Head')], NOW);
    expect(learnLoadout(held, [worn('padded helm', 'Head')], NOW + 5000)).toBe(held);
  });

  /* The listing annotates and prose does not — `padded helm (Head)` against
     `padded helm` is one item, which is `sameItem`'s whole job. */
  it('reads the listing spelling and the sentence spelling as one item', () => {
    const held = learnLoadout([], [worn('padded helm', 'Head')], NOW);
    expect(learnLoadout(held, [worn('the padded helm', 'Head')], NOW + 1)).toBe(held);
  });

  it('sorts by slot, so a file written twice from the same facts is the same file', () => {
    const after = learnLoadout(
      [],
      [worn('boots', 'Feet'), worn('helm', 'Head'), worn('vest', 'Torso')],
      NOW
    );
    expect(after.map((entry) => entry.slot)).toEqual(['Feet', 'Head', 'Torso']);
  });

  /* Cretin wore a silver ring and a moonstone ring; one `Finger` entry kept
     only the last listed, and the other was never put back (2026-11-19). */
  describe('a slot of two places', () => {
    const rings = [worn('silver ring', 'Finger'), worn('moonstone ring', 'Finger')];
    const names = (loadout: Loadout): string[] => loadout.map((entry) => entry.item);

    it('saves both rings, and is the same loadout on the next listing', () => {
      const held = learnLoadout([], rings, NOW);
      expect(names(held)).toEqual(['silver ring', 'moonstone ring']);
      expect(learnLoadout(held, rings, NOW + 1000)).toBe(held);
    });

    it('keeps a ring that came off, and gives its place to a third ring worn', () => {
      const held = learnLoadout([], rings, NOW);
      const one = [worn('moonstone ring', 'Finger'), carried({ name: 'silver ring' })];
      expect(learnLoadout(held, one, NOW + 1000)).toBe(held);
      const after = learnLoadout(held, [...one, worn('pearl ring', 'Finger')], NOW + 2000);
      expect(names(after)).toEqual(['pearl ring', 'moonstone ring']);
    });

    it('saves no spare ring while both places are held since a death', () => {
      const held = learnLoadout([], rings, NOW).map((entry) => ({
        ...entry,
        locked: { at: NOW, from: null }
      }));
      expect(learnLoadout(held, [worn('pearl ring', 'Finger')], NOW + 1000)).toBe(held);
    });

    it('saves no spare ring on the bare finger while the other ring is held', () => {
      const held: Loadout = [
        { slot: 'Finger', item: 'moonstone ring', at: NOW, locked: { at: NOW, from: null } }
      ];
      expect(learnLoadout(held, [worn('pearl ring', 'Finger')], NOW + 1000)).toBe(held);
    });

    it('puts both back on', () => {
      const plan = restorePlan(
        learnLoadout([], rings, NOW),
        rings.map((ring) => carried({ name: ring.name }))
      );
      expect(plan.commands).toEqual(['wear silver ring', 'wear moonstone ring']);
    });

    /* With both fingers full `wear` replaces the first place, so the second
       saved ring would take the first off again (`roomFor`). */
    it('takes a spare ring off before each saved ring goes on a full hand', () => {
      const plan = restorePlan(learnLoadout([], rings, NOW), [
        ...rings.map((ring) => carried({ name: ring.name })),
        worn('pearl ring', 'Finger'),
        worn('jade ring', 'Finger')
      ]);
      expect(plan.commands).toEqual([
        'remove pearl ring',
        'wear silver ring',
        'remove jade ring',
        'wear moonstone ring'
      ]);
    });
  });
});

describe('putting back what was on', () => {
  const loadout: Loadout = [
    { slot: 'Head', item: 'padded helm', at: NOW, locked: null },
    { slot: 'Torso', item: 'padded vest', at: NOW, locked: null }
  ];

  it('wears what the pack holds and the character is not using', () => {
    const plan = restorePlan(loadout, [
      carried({ name: 'padded helm' }),
      carried({ name: 'padded vest' })
    ]);
    expect(plan.commands).toEqual(['wear padded helm', 'wear padded vest']);
    expect(plan.missing).toEqual([]);
  });

  /* Re-wearing something already on earns `You are already wearing …`, a
     command spent to be told so. */
  it('leaves alone what is already in use', () => {
    const plan = restorePlan(loadout, [
      worn('padded helm', 'Head'),
      carried({ name: 'padded vest' })
    ]);
    expect(plan.commands).toEqual(['wear padded vest']);
  });

  /*
   * After a death the difference between "put back on" and "gone" is the thing
   * the player most needs to know, and a button that quietly did one of two
   * would hide it.
   */
  it('reports kit the pack no longer holds rather than asking for it', () => {
    const plan = restorePlan(loadout, [carried({ name: 'padded helm' })]);
    expect(plan.commands).toEqual(['wear padded helm']);
    expect(plan.missing).toEqual(['padded vest']);
  });

  it('does nothing at all when everything is already on', () => {
    const plan = restorePlan(loadout, [worn('padded helm', 'Head'), worn('padded vest', 'Torso')]);
    expect(plan).toEqual({ commands: [], missing: [], overflow: 0 });
  });

  /* Cretin's fifteen were cut to ten and five stayed in the pack (2026-11-19). */
  it('puts every saved item back on, however many', () => {
    const many: Loadout = Array.from({ length: 15 }, (_, at) => ({
      slot: `Slot${at}`,
      item: `item${at}`,
      at: NOW,
      locked: null
    }));
    const plan = restorePlan(
      many,
      many.map((entry) => carried({ name: entry.item }))
    );
    expect(plan.commands).toHaveLength(15);
    expect(plan.overflow).toBe(0);
  });

  /* Lit whenever a slot is recorded, everything on or not (todo 18): the
     press makes sure, and says so when nothing was off. */
  it('is pressable whenever a slot is recorded', () => {
    expect(canRestore(loadout)).toBe(true);
    expect(canRestore([])).toBe(false);
  });

  /* The light is `AutoLight`'s (user, 2026-10-03): re-equipping a torch would
     light it in daylight. */
  describe('the readied light', () => {
    const torch: Loadout = [{ slot: 'Readied', item: 'torch', at: NOW, locked: null }];

    it('is never worn by a re-equip', () => {
      const plan = restorePlan([...loadout, ...torch], [carried({ name: 'torch' })]);
      expect(plan.commands).toEqual([]);
      expect(plan.missing).toEqual(['padded helm', 'padded vest']);
    });

    it('does not light the button on its own', () => {
      expect(canRestore(torch)).toBe(false);
    });
  });
});

describe('putting on everything the realm says can be worn', () => {
  const wearable = (name: string): boolean => name !== 'healing potion';

  it('wears what the realm places in a slot and leaves the rest', () => {
    const plan = equipAllPlan(
      [carried({ name: 'padded helm' }), carried({ name: 'healing potion' })],
      wearable,
      10
    );
    expect(plan.commands).toEqual(['wear padded helm']);
  });

  it('leaves alone what is already in use', () => {
    const plan = equipAllPlan([worn('padded helm', 'Head')], wearable, 10);
    expect(plan.commands).toEqual([]);
  });

  /* `You are already wearing copper ring!`: a spare is never put on the other finger. */
  it('leaves a spare of an item already worn', () => {
    const plan = equipAllPlan(
      [worn('copper ring', 'Finger'), carried({ name: 'copper ring' })],
      wearable,
      10
    );
    expect(plan.commands).toEqual([]);
  });

  /* Asking twice puts the spare on the same hands, which the server refuses. */
  it('asks once for two of one name', () => {
    const plan = equipAllPlan(
      [carried({ name: 'padded gloves' }), carried({ name: 'padded gloves' })],
      wearable,
      10
    );
    expect(plan.commands).toEqual(['wear padded gloves']);
  });

  /*
   * An item the realm does not know answers no. A private realm's own item is
   * exactly where the client knows nothing, and a wrong `wear` is broadcast.
   */
  it('offers nothing for a pack the realm cannot place', () => {
    expect(equipAllPlan([carried({ name: 'strange thing' })], () => false, 10).commands).toEqual(
      []
    );
  });
});

describe('putting the pack on the floor', () => {
  /* `drop` takes an item off on the way down, and a *Drop all* that left the
     kit on would be one nobody could use for the thing it is for. */
  it('drops what is worn as well as what is carried', () => {
    const plan = dropAllPlan([worn('padded helm', 'Head'), carried({ name: 'rope' })], 10);
    expect(plan.commands).toEqual(['drop padded helm', 'drop rope']);
  });

  it('stops at the cap and says how many were left', () => {
    const pack = Array.from({ length: 4 }, (_, at) => carried({ name: `item${at}` }));
    const plan = dropAllPlan(pack, 2);
    expect(plan.commands).toHaveLength(2);
    expect(plan.overflow).toBe(2);
  });

  it('does nothing with an empty pack', () => {
    expect(dropAllPlan([], 10)).toEqual({ commands: [], missing: [], overflow: 0 });
  });
});

describe('one item, on and off again', () => {
  /*
   * The two single-row buttons, which are the only gear actions that compose no
   * plan — main resolves the name against the pack and sends one of these.
   */
  it('puts one on with the realm’s own verb', () => {
    expect(equip('padded helm')).toBe('wear padded helm');
  });

  /* `remove`, never `drop`: the second would put the kit on the floor of a
     room anybody standing in can pick it up from. */
  it('takes one off without putting it on the floor', () => {
    expect(unequip('padded helm')).toBe('remove padded helm');
  });

  /*
   * Both halves of the union move together. Main validates a renderer's
   * payload against this list before anything reaches a socket, and an action
   * the card can send but the list does not name is a button that silently
   * does nothing.
   */
  it('names both of them in the closed union main checks against', () => {
    expect(GEAR_ACTIONS).toContain('equip');
    expect(GEAR_ACTIONS).toContain('remove');
  });
});

/*
 * The realm's own restriction columns, measured against `gmud20230902` on
 * 2026-08-31 and checked here against the one case there is a transcript for:
 * a Mystic clicked the pack's own button for a `silver holy amulet` and the
 * server answered `You may not wear that item!`.
 */
describe('who the realm lets wear a thing', () => {
  /** The Mystic from the transcript: class 15, race Halfling, level 28. */
  const mystic: Wearer = {
    classId: 15,
    raceId: 4,
    level: 28,
    strength: 40,
    alignment: null,
    weaponType: null,
    armourType: null,
    antiMagic: false,
    classNames: { 3: 'Paladin', 4: 'Cleric', 5: 'Priest', 6: 'Missionary', 15: 'Mystic' },
    raceNames: { 4: 'Halfling', 5: 'Elf' }
  };

  const item = (over: EquipRestrictions = {}): EquipRestrictions => ({ slot: 'Neck', ...over });

  it('refuses an item whose class list leaves this character out', () => {
    // `silver holy amulet`: ClassRest 3, 4, 5, 6 — the four holy classes.
    const blocked = equipBlock(item({ classes: [3, 4, 5, 6] }), mystic);
    expect(blocked).toEqual({ kind: 'class', allowed: [3, 4, 5, 6] });
  });

  /* The positive control from the same transcript, and the reason the list is
     read as an allow-list rather than a deny-list: `silver ring` restricts
     nobody and went on without complaint. */
  it('allows an item that restricts nobody', () => {
    expect(equipBlock(item(), mystic)).toBeNull();
  });

  it('allows an item whose class list names this character', () => {
    expect(equipBlock(item({ classes: [12, 15] }), mystic)).toBeNull();
  });

  it('refuses on race the same way', () => {
    // `Caladbolg` is the realm's one race-restricted item: Elf, and this is a
    // Halfling.
    expect(equipBlock(item({ races: [5] }), mystic)).toEqual({ kind: 'race', allowed: [5] });
  });

  it('refuses an item above this character’s level', () => {
    expect(equipBlock(item({ minLevel: 50 }), mystic)).toEqual({
      kind: 'level',
      needs: 50,
      has: 28
    });
  });

  it('allows an item at exactly the level it asks for', () => {
    expect(equipBlock(item({ minLevel: 28 }), mystic)).toBeNull();
  });

  /*
   * Todo 33: platinum mace (StrReq 45) went on a Strength 40 Priest with
   * `This weapon feels heavy in your hands.` The server never refuses on
   * strength (`EquipCommand.cs:147`), so neither does this.
   */
  it('lets a weapon over the character’s strength go on, marked heavy', () => {
    const mace = item({ kind: 'weapon', weapon: { strength: 90 } });
    expect(equipBlock(mace, mystic)).toBeNull();
    expect(weaponHeavy(mace, mystic)).toEqual({ needs: 90, has: 40 });
  });

  it('offers the heavy weapon with the note, in the one verdict the card and listing share', () => {
    const said: UiLookup = (key, params) => JSON.stringify({ key, params });
    const mace = {
      ...wireItem('platinum mace'),
      id: 348,
      realmSlot: 'Weapon Hand',
      kind: 'weapon' as const,
      weapon: { min: 6, max: 15, kind: 0, strength: 45 }
    };
    const verdict = equipVerdict(mace, mystic, said);
    expect(verdict.state).toBe('wearable');
    expect(JSON.parse(verdict.label)).toEqual({
      key: 'cards.inventory.equipHeavyTooltip',
      params: { item: 'platinum mace', needed: 45, have: 40 }
    });
    // The control: the same mace on a stronger character carries the plain tooltip.
    const strong = equipVerdict(mace, { ...mystic, strength: 45 }, said);
    expect(JSON.parse(strong.label).key).toBe('cards.inventory.equipTooltip');
  });

  it('marks nothing heavy at exactly its strength, or with either half unknown', () => {
    expect(weaponHeavy(item({ weapon: { strength: 40 } }), mystic)).toBeNull();
    expect(weaponHeavy(item({ weapon: { strength: 90 } }), UNKNOWN_WEARER)).toBeNull();
    expect(weaponHeavy(item({ weapon: {} }), mystic)).toBeNull();
  });

  /*
   * The rule this whole feature turns on. Race, class and level are null until
   * a stat sheet has printed, and a client that read those as "level 0, no
   * class" would grey out the entire pack of a character that had merely not
   * typed `st` yet — hiding wearable kit behind a reason it cannot state.
   */
  it('refuses nothing while the character is unknown', () => {
    const strict = item({ classes: [3], races: [5], minLevel: 99, weapon: { strength: 99 } });
    expect(equipBlock(strict, UNKNOWN_WEARER)).toBeNull();
  });

  it('checks each axis only where that half is known', () => {
    const half: Wearer = { ...UNKNOWN_WEARER, level: 10 };
    // The class list cannot be judged, so the level is what answers.
    expect(equipBlock(item({ classes: [3], minLevel: 40 }), half)).toEqual({
      kind: 'level',
      needs: 40,
      has: 10
    });
  });

  /* Who you are before what you have reached: a class restriction never
     changes and a level does, so the first is the one worth reading. */
  it('reports the reason that will still be true tomorrow', () => {
    const blocked = equipBlock(item({ classes: [3], minLevel: 99 }), mystic);
    expect(blocked?.kind).toBe('class');
  });

  it('knows what the realm gives no slot to at all', () => {
    // A glass jug: `Worn` 0, so the realm names no slot and it is not kit.
    expect(isWearable({})).toBe(false);
    expect(isWearable({ slot: 'Neck' })).toBe(true);
    // An item the realm does not carry is not the same as one it says is not
    // wearable, and the card keeps the button rather than guessing.
    expect(isWearable(undefined)).toBe(false);
  });
});

/*
 * The equipment sets (todo 00). Shaped on the report's own example: plate
 * boots while fighting, brown leather boots while walking, and a magic weapon
 * for one boss the lap otherwise fights with throwing hammers.
 */
describe('choosing a kit for the situation', () => {
  const sets: GearSet[] = [
    { name: 'Moving', when: 'moving', mob: '', wear: ['brown leather boots'] },
    { name: 'Default', when: 'default', mob: '', wear: ['plate boots'] },
    { name: 'Boss', when: 'fighting', mob: 'nasty sandworm', wear: ['nexus spear'] }
  ];
  // What the character had on before any set went on (`wornBefore`).
  const base = ['plate boots', 'lifestealer'];
  const SLOTS: Record<string, string> = {
    'plate boots': 'Feet',
    'brown leather boots': 'Feet',
    lifestealer: WEAPON_HAND,
    'nexus spear': WEAPON_HAND,
    'golden chalice': OFF_HAND,
    'lightstone ring': 'Finger',
    'ruby ring': 'Finger',
    'brass ring': 'Finger',
    'gold ring': 'Finger',
    'witchwood bracelet': 'Wrist',
    'silver bracelet': 'Wrist',
    'ivory bracelet': 'Wrist',
    'leather belt': 'Waist',
    'silver belt': 'Waist',
    'gold belt': 'Waist'
  };
  const slotOf = (name: string): string | null => SLOTS[name] ?? null;
  const still: GearSituation = {
    moving: false,
    resting: null,
    fighting: false,
    backstab: false,
    target: null
  };
  /** `kitFor` over a base, with no place layer and every weapon one-handed. */
  const kitOver = (
    written: readonly GearSet[],
    now: GearSituation,
    before: readonly string[]
  ): Map<string, string> => kitFor(written, now, slotOf, NO_PLACE, undefined, before);

  it('wears the default set in a fight and idle, and a monster’s set against it', () => {
    expect(overlayFor(sets, still)).toBeNull();
    expect(overlayFor(sets, { ...still, moving: true })?.name).toBe('Moving');
    expect(overlayFor(sets, { ...still, fighting: true })).toBeNull();
    // The monster narrows it; another monster does not reach the boss row.
    const boss = { ...still, fighting: true, target: 'nasty sandworm' };
    expect(overlayFor(sets, boss)?.name).toBe('Boss');
    expect(overlayFor(sets, { ...boss, target: 'big sandworm' })).toBeNull();
    // A lap is under way through its fights: moving is only the walking between them.
    expect(overlayFor(sets, { ...still, moving: true, fighting: true })).toBeNull();
    expect(overlayFor(sets, { ...boss, moving: true })?.name).toBe('Boss');
    expect([...kitOver(sets, { ...still, moving: true, fighting: true }, base)]).toEqual([
      ['feet', 'plate boots'],
      ['weapon hand', 'lifestealer']
    ]);
  });

  it('lays what is held over every set, and leaves a held ring on the finger a set has it on', () => {
    const rings: GearSet[] = [
      { name: 'Default', when: 'default', mob: '', wear: ['lightstone ring', 'ruby ring'] }
    ];
    const kit = (held: Map<string, string>): string[] => [
      ...kitFor(rings, still, slotOf, { ...NO_PLACE, held }).values()
    ];
    expect(kit(new Map([['finger', 'ruby ring']]))).toEqual(['lightstone ring', 'ruby ring']);
    expect(kit(new Map([['finger', 'sapphire ring']]))).toEqual(['sapphire ring', 'ruby ring']);
  });

  it('checks moving, then resting for mana, then for HP (the user, 2026-12-15)', () => {
    const all: GearSet[] = [
      ...sets,
      { name: 'Health', when: 'resting-hp', mob: '', wear: ['lightstone ring'] },
      { name: 'Mana', when: 'resting-mana', mob: '', wear: ['ruby ring'] }
    ];
    // A lap held for a rest is resting, not moving.
    expect(overlayFor(all, { ...still, moving: true, resting: 'mana' })?.name).toBe('Mana');
    expect(overlayFor(all, { ...still, moving: true, resting: 'hp' })?.name).toBe('Health');
    expect(overlayFor(all, { ...still, moving: true })?.name).toBe('Moving');
  });

  /*
   * MegaMUD's `PreRestCmd` as a set (todo 60): a rest wanted or under way.
   * It outranks a held walk's moving set and the backstab set, which the
   * walker's next step puts on anyway, and gives way to a fight.
   */
  it('wears the resting set over a held walk, and not in a fight', () => {
    const withRest: GearSet[] = [
      ...sets,
      { name: 'Backstab', when: 'backstab', mob: '', wear: ['nexus spear'] },
      { name: 'Resting', when: 'resting-hp', mob: '', wear: ['lightstone ring'] }
    ];
    const resting: GearSituation = { ...still, resting: 'hp' };
    expect(overlayFor(sets, resting)).toBeNull();
    expect(overlayFor(withRest, resting)?.name).toBe('Resting');
    expect(overlayFor(withRest, { ...resting, backstab: true })?.name).toBe('Resting');
    expect(overlayFor(withRest, { ...resting, moving: true })?.name).toBe('Resting');
    expect(overlayFor(withRest, { ...resting, fighting: true })).toBeNull();
  });

  /* A rest is for one vital (`RestFor`), and each has its own set. */
  it('takes the resting set written for the vital the rest is for', () => {
    const rests: GearSet[] = [
      { name: 'Health', when: 'resting-hp', mob: '', wear: ['lightstone ring'] },
      { name: 'Mana', when: 'resting-mana', mob: '', wear: ['ruby ring'] },
      { name: 'Default', when: 'default', mob: '', wear: ['plate boots'] }
    ];
    expect(overlayFor(rests, { ...still, resting: 'hp' })?.name).toBe('Health');
    expect(overlayFor(rests, { ...still, resting: 'mana' })?.name).toBe('Mana');
    expect(overlayFor(rests, still)).toBeNull();
    expect(overlayFor(rests, { ...still, resting: 'hp', fighting: true })).toBeNull();
    expect(overlayFor(rests, { ...still, resting: 'mana', fighting: true })).toBeNull();
  });

  it('lays the set over the base rather than replacing it', () => {
    // Walking: the boots are the moving set's and the weapon is still the base's.
    expect([...kitOver(sets, { ...still, moving: true }, base)]).toEqual([
      ['feet', 'brown leather boots'],
      ['weapon hand', 'lifestealer']
    ]);
    // And with nothing applying, the base alone.
    expect([...kitOver(sets, still, base)]).toEqual([
      ['feet', 'plate boots'],
      ['weapon hand', 'lifestealer']
    ]);
    // With nothing taken off, the default set alone; with no default set, no kit.
    expect([...kitFor(sets, still, slotOf)]).toEqual([['feet', 'plate boots']]);
    expect([...kitFor(sets.slice(0, 1), still, slotOf)]).toEqual([]);
  });

  it('lays the default set over what was taken off, so a slot it names never waits for it', () => {
    // Sash of the learned was taken off before; the default set names the mage's.
    const kit = kitOver(
      [{ name: 'Default', when: 'default', mob: '', wear: ['silver belt'] }],
      still,
      ['leather belt', 'lifestealer']
    );
    expect([...kit]).toEqual([
      ['waist', 'silver belt'],
      ['weapon hand', 'lifestealer']
    ]);
  });

  /*
   * MegaMUD's `BsWeapon` as a set (todo 02): the weapon to open with, worn
   * between fights while the opener is a backstab, and the fighting set once
   * the fight is on. Laid over the moving set, so a walk keeps its boots.
   */
  it('wears the backstab set between fights, and the default set once one starts', () => {
    const withStab: GearSet[] = [
      ...sets,
      { name: 'Backstab', when: 'backstab', mob: '', wear: ['nexus spear'] }
    ];
    const ready = { ...still, backstab: true };
    expect(overlayFor(sets, ready)).toBeNull();
    expect(overlayFor(withStab, still)).toBeNull();
    expect(overlayFor(withStab, ready)?.name).toBe('Backstab');
    expect(overlayFor(withStab, { ...ready, moving: true })?.name).toBe('Backstab');
    expect(overlayFor(withStab, { ...ready, fighting: true })).toBeNull();
    expect([...kitOver(withStab, { ...ready, moving: true }, base)]).toEqual([
      ['feet', 'brown leather boots'],
      ['weapon hand', 'nexus spear']
    ]);
    expect([...kitOver(withStab, ready, base)]).toEqual([
      ['feet', 'plate boots'],
      ['weapon hand', 'nexus spear']
    ]);
  });

  /*
   * The ordering rule, which is the whole reason this is a plan rather than a
   * list of `wear`s: `UseCommand`'s own refusal is about the hand, and the
   * server will not put a two-hander on over a held shield.
   */
  it('takes the off-hand off before a two-handed weapon goes on', () => {
    const hands = (name: string): 1 | 2 | null => (name === 'nexus spear' ? 2 : 1);
    const pack = [
      worn('golden chalice', OFF_HAND),
      worn('lifestealer', WEAPON_HAND),
      carried({ name: 'nexus spear' })
    ];
    const kit = kitOver(sets, { ...still, fighting: true, target: 'nasty sandworm' }, base);
    expect(swapPlan(kit, pack, 10, hands).commands).toEqual([
      'remove golden chalice',
      'wear nexus spear'
    ]);
  });

  it('sends the weapon hand before the rest, so coming back frees the hand first', () => {
    const hands = (): 1 | 2 | null => 1;
    const pack = [carried({ name: 'lifestealer' }), carried({ name: 'plate boots' })];
    expect(swapPlan(kitOver(sets, still, base), pack, 10, hands).commands).toEqual([
      'wear lifestealer',
      'wear plate boots'
    ]);
  });

  it('reports what the pack does not hold rather than asking for it', () => {
    const plan = swapPlan(kitOver(sets, still, base), [], 10, () => 1);
    expect(plan.commands).toEqual([]);
    expect(plan.missing.sort()).toEqual(['lifestealer', 'plate boots']);
  });

  it('leaves alone what is already on', () => {
    const pack = [worn('plate boots', 'Feet'), worn('lifestealer', WEAPON_HAND)];
    expect(swapPlan(kitOver(sets, still, base), pack, 10, () => 1).commands).toEqual([]);
  });

  /*
   * There is no set for otherwise (the user, 2026-12-04): what a set takes
   * off is listed while it applies, and is the base the kit goes back to.
   */
  describe('what the sets take off', () => {
    const hands = (name: string): 1 | 2 | null => (name === 'nexus spear' ? 2 : 1);
    const belted: GearSet[] = [{ name: 'Moving', when: 'moving', mob: '', wear: ['silver belt'] }];
    const walking: GearSituation = { ...still, moving: true };

    it('lists the worn item in a slot a set fills, and never the set’s own', () => {
      const pack = [worn('leather belt', 'Waist'), carried({ name: 'silver belt' })];
      expect(displacedBy(belted, walking, pack, slotOf)).toEqual([
        { slot: 'waist', item: 'leather belt' }
      ]);
      const swapped = [carried({ name: 'leather belt' }), worn('silver belt', 'Waist')];
      expect(displacedBy(belted, walking, swapped, slotOf)).toEqual([]);
    });

    it('lists the off-hand item under a two-handed weapon', () => {
      const pack = [
        worn('lifestealer', WEAPON_HAND),
        worn('golden chalice', OFF_HAND),
        carried({ name: 'nexus spear' })
      ];
      const boss = { ...still, fighting: true, target: 'nasty sandworm' };
      expect(displacedBy(sets, boss, pack, slotOf, hands)).toEqual([
        { slot: 'weapon hand', item: 'lifestealer' },
        { slot: 'off-hand', item: 'golden chalice' }
      ]);
    });

    it('lists both worn rings when a set names one, and nothing in a slot no set fills', () => {
      const ring: GearSet[] = [{ name: 'Moving', when: 'moving', mob: '', wear: ['ruby ring'] }];
      const pack = [
        worn('lightstone ring', 'Finger'),
        worn('brass ring', 'Finger'),
        worn('plate boots', 'Feet'),
        carried({ name: 'ruby ring' })
      ];
      expect(displacedBy(ring, walking, pack, slotOf)).toEqual([
        { slot: 'finger', item: 'lightstone ring' },
        { slot: 'finger', item: 'brass ring' }
      ]);
    });

    const off: TakenOff[] = [{ slot: 'waist', item: 'leather belt' }];

    it('keeps an item taken off until it is seen worn with nothing taking it off', () => {
      const swapped = [carried({ name: 'leather belt' }), worn('silver belt', 'Waist')];
      expect(wornBefore(off, swapped, [])).toEqual(off);
      // Worn again while the set still applies: it is about to come off again.
      const back = [worn('leather belt', 'Waist'), carried({ name: 'silver belt' })];
      expect(wornBefore(off, back, off)).toEqual(off);
      expect(wornBefore(off, back, [])).toEqual([]);
    });

    it('drops an item the pack no longer lists', () => {
      // The first test is the control: the same belt still carried is kept.
      expect(wornBefore(off, [worn('silver belt', 'Waist')], [])).toEqual([]);
    });

    it('goes back to the original after a second set over the same slot', () => {
      const second: GearSet[] = [
        ...belted,
        { name: 'Resting', when: 'resting-hp', mob: '', wear: ['gold belt'] }
      ];
      const pack = [
        carried({ name: 'leather belt' }),
        worn('silver belt', 'Waist'),
        carried({ name: 'gold belt' })
      ];
      const resting = { ...still, resting: 'hp' as const };
      const taken = displacedBy(second, resting, pack, slotOf);
      expect(taken).toEqual([{ slot: 'waist', item: 'silver belt' }]);
      // The silver belt was the moving set's, never the character's own.
      const before = wornBefore(off, pack, taken);
      expect(before).toEqual(off);
      // Control: with nothing waiting to go back, the same belt taken off is kept.
      expect(wornBefore([], pack, taken)).toEqual(taken);
      // The default set is the kit: what it replaces is never owed back.
      const kit: GearSet[] = [{ name: 'Default', when: 'default', mob: '', wear: ['gold belt'] }];
      expect(displacedBy(kit, still, pack, slotOf)).toEqual([]);
      expect([
        ...kitOver(
          second,
          still,
          before.map((each) => each.item)
        )
      ]).toEqual([['waist', 'leather belt']]);
    });
  });

  /*
   * Two rings to a hand (todo 859): a finger holds two (`WORN_SLOT_HOLDS`), so
   * a set naming two keeps both, and a full hand gives up a ring no set names
   * before a set ring goes on, or the two set rings take each other off.
   */
  describe('two rings', () => {
    const fight: GearSituation = { ...still, fighting: true };
    const ringed: GearSet[] = [
      { name: 'Default', when: 'default', mob: '', wear: ['lightstone ring', 'ruby ring'] }
    ];

    it('keeps both rings a set names', () => {
      expect([...kitFor(ringed, fight, slotOf)]).toEqual([
        ['finger', 'lightstone ring'],
        ['finger/2', 'ruby ring']
      ]);
    });

    it('takes a ring the set does not name off a full hand first', () => {
      const pack = [
        worn('lightstone ring', 'Finger'),
        worn('brass ring', 'Finger'),
        carried({ name: 'ruby ring' })
      ];
      expect(swapPlan(kitFor(ringed, fight, slotOf), pack, 10, () => 1).commands).toEqual([
        'remove brass ring',
        'wear ruby ring'
      ]);
    });

    it('wears into a free finger without taking anything off', () => {
      const pack = [worn('lightstone ring', 'Finger'), carried({ name: 'ruby ring' })];
      expect(swapPlan(kitFor(ringed, fight, slotOf), pack, 10, () => 1).commands).toEqual([
        'wear ruby ring'
      ]);
    });

    it('leaves the other ring on when a set names one', () => {
      const one: GearSet[] = [{ name: 'Default', when: 'default', mob: '', wear: ['ruby ring'] }];
      const pack = [worn('brass ring', 'Finger'), carried({ name: 'ruby ring' })];
      expect(swapPlan(kitFor(one, fight, slotOf), pack, 10, () => 1).commands).toEqual([
        'wear ruby ring'
      ]);
    });

    it('wears a ring named twice once, as the server refuses a second copy', () => {
      const twice: GearSet[] = [
        { name: 'Default', when: 'default', mob: '', wear: ['gold ring', 'gold ring'] }
      ];
      expect([...kitFor(twice, fight, slotOf)]).toEqual([['finger', 'gold ring']]);
      const pack = [
        worn('gold ring', 'Finger'),
        worn('brass ring', 'Finger'),
        carried({ name: 'gold ring' })
      ];
      expect(swapPlan(kitFor(twice, fight, slotOf), pack, 10, () => 1).commands).toEqual([]);
    });

    it("keeps the base's first ring when an overlay names its second", () => {
      const rings = ['lightstone ring', 'ruby ring'];
      const over: GearSet[] = [{ name: 'Default', when: 'default', mob: '', wear: ['ruby ring'] }];
      expect([...kitOver(over, fight, rings)]).toEqual([
        ['finger', 'lightstone ring'],
        ['finger/2', 'ruby ring']
      ]);
      // Control: an overlay naming a new ring replaces the first.
      const other: GearSet[] = [
        { name: 'Default', when: 'default', mob: '', wear: ['brass ring'] }
      ];
      expect([...kitOver(other, fight, rings)]).toEqual([
        ['finger', 'brass ring'],
        ['finger/2', 'ruby ring']
      ]);
    });
  });

  /*
   * Cretin, 2026-12-16 (OCI log): the default set wears a witchwood bracelet,
   * the mana set a silver one, and an ivory bracelet in no set stays on. The
   * mana set took the ivory one off and kept the witchwood.
   */
  describe('a set swapping one of two bracelets', () => {
    const cretin: GearSet[] = [
      { name: 'Fighting', when: 'default', mob: '', wear: ['witchwood bracelet'] },
      { name: 'Resting for Mana', when: 'resting-mana', mob: '', wear: ['silver bracelet'] }
    ];
    const ofSets = cretin.flatMap((set) => set.wear);
    const resting: GearSituation = { ...still, resting: 'mana' };

    it('takes off the default set’s bracelet for the resting set’s', () => {
      const pack = [
        worn('ivory bracelet', 'Wrist'),
        worn('witchwood bracelet', 'Wrist'),
        carried({ name: 'silver bracelet' })
      ];
      const displaced = displacedBy(cretin, resting, pack, slotOf);
      const before = wornBefore([], pack, displaced).map((each) => each.item);
      const kit = kitOver(cretin, resting, before);
      expect([...kit.values()]).toEqual(['ivory bracelet', 'silver bracelet']);
      expect(swapPlan(kit, pack, 10, () => 1, ofSets).commands).toEqual([
        'remove witchwood bracelet',
        'wear silver bracelet'
      ]);
    });

    it('takes the resting set’s bracelet off when the default set’s goes back', () => {
      // Listed first, so without `ofSets` the ivory bracelet is the one taken off.
      const pack = [
        worn('ivory bracelet', 'Wrist'),
        worn('silver bracelet', 'Wrist'),
        carried({ name: 'witchwood bracelet' })
      ];
      const kit = kitOver(cretin, still, []);
      expect(swapPlan(kit, pack, 10, () => 1).commands).toEqual([
        'remove ivory bracelet',
        'wear witchwood bracelet'
      ]);
      expect(swapPlan(kit, pack, 10, () => 1, ofSets).commands).toEqual([
        'remove silver bracelet',
        'wear witchwood bracelet'
      ]);
    });
  });
});

/*
 * The off-round invocation (todo 00, case 2). The server's two facts are what
 * shape it: `use` will not take a weapon that is not in hand, and the target
 * is split off the item name by `GetPossibleItemStacks` itself.
 */
describe('using an item between rounds', () => {
  const hands = (name: string): 1 | 2 | null => (name === 'nexus spear' ? 2 : 1);

  it('puts the weapon in hand, uses it, and puts the kit back', () => {
    const pack = [
      worn('golden chalice', OFF_HAND),
      worn('lifestealer', WEAPON_HAND),
      carried({ name: 'nexus spear' })
    ];
    expect(offRoundPlan('nexus spear', 'nasty sandworm', pack, hands)).toEqual([
      'remove golden chalice',
      'wear nexus spear',
      'use nexus spear nasty sandworm',
      'wear lifestealer',
      'wear golden chalice'
    ]);
  });

  /* One-handed: the off-hand never has to move, so it is three commands. */
  it('leaves the off-hand alone for a one-handed weapon', () => {
    const pack = [
      worn('golden chalice', OFF_HAND),
      worn('lifestealer', WEAPON_HAND),
      carried({ name: 'throwing hammer' })
    ];
    expect(offRoundPlan('throwing hammer', 'big sandworm', pack, hands)).toEqual([
      'wear throwing hammer',
      'use throwing hammer big sandworm',
      'wear lifestealer'
    ]);
  });

  /* A bless weapon in the pack, used on the character itself (todo 42). */
  it('uses the item on the character when there is no target', () => {
    const pack = [
      worn('golden chalice', OFF_HAND),
      worn('lifestealer', WEAPON_HAND),
      carried({ name: 'nexus spear' })
    ];
    expect(offRoundPlan('nexus spear', null, pack, hands)).toEqual([
      'remove golden chalice',
      'wear nexus spear',
      'use nexus spear',
      'wear lifestealer',
      'wear golden chalice'
    ]);
  });

  it('is one command when the item is already the weapon in hand', () => {
    const pack = [worn('nexus spear', WEAPON_HAND)];
    expect(offRoundPlan('nexus spear', 'big sandworm', pack, hands)).toEqual([
      'use nexus spear big sandworm'
    ]);
  });

  it('sends nothing for an item the pack does not hold, or with nothing to aim at', () => {
    expect(offRoundPlan('nexus spear', 'big sandworm', [], hands)).toEqual([]);
    expect(offRoundPlan('nexus spear', '', [worn('nexus spear', WEAPON_HAND)], hands)).toEqual([]);
  });
});

/**
 * The rest of `ItemType.CanPlayerUseItem` (`ItemType.cs:250–470`): the
 * alignment gates first, `ClassOk` beside `ClassRest`, and the class's own
 * armour and weapon kinds, lifted where the item names the class or race.
 */
describe('what else the server checks before an item goes on', () => {
  const mage: Wearer = {
    ...UNKNOWN_WEARER,
    classId: 12,
    raceId: 1,
    level: 20,
    alignment: 'Neutral',
    weaponType: 9,
    armourType: 1
  };

  it('refuses a good-only item to a neutral character, and allows it to a good one', () => {
    const halo: EquipRestrictions = { slot: 'Head', abilities: [[97, 0]] };
    expect(equipBlock(halo, mage)).toEqual({ kind: 'alignment', has: 'Neutral' });
    expect(equipBlock(halo, { ...mage, alignment: 'Good' })).toBeNull();
  });

  it('reads an evil threshold off the row, and leaves a band it runs through unknown', () => {
    // `hellblade`: Evil 250. Criminal (80–120) is refused; Villain (120–210) is below it too.
    const blade: EquipRestrictions = { slot: 'Weapon Hand', abilities: [[98, 250]] };
    expect(equipBlock(blade, { ...mage, alignment: 'Criminal' })?.kind).toBe('alignment');
    // FIEND's band (210–1000) straddles 250: unknown, so not refused.
    expect(equipBlock(blade, { ...mage, alignment: 'FIEND' })).toBeNull();
  });

  it('refuses anything Magical to a class with AntiMagic, and nothing while the class is unread', () => {
    // `scroll of illuminate` carries `Magical 1`; the Witchunter's class row `AntiMagic`.
    const scroll: EquipRestrictions = { abilities: [[28, 1]] };
    expect(equipBlock(scroll, { ...mage, antiMagic: true })).toEqual({ kind: 'antiMagic' });
    expect(equipBlock(scroll, { ...mage, antiMagic: false })).toBeNull();
    expect(equipBlock(scroll, { ...mage, antiMagic: null })).toBeNull();
  });

  it('refuses past MaxLevel, at it allows', () => {
    const staff: EquipRestrictions = { slot: 'Weapon Hand', abilities: [[136, 20]] };
    expect(equipBlock(staff, mage)).toBeNull();
    expect(equipBlock(staff, { ...mage, level: 21 })).toEqual({
      kind: 'maxLevel',
      most: 20,
      has: 21
    });
  });

  // The server reads each ability's sum and refuses under the level, so a stated 0 refuses everybody.
  it('reads MaxLevel and Magical as the sum of the row, as the server does', () => {
    expect(equipBlock({ abilities: [[136, 0]] }, mage)?.kind).toBe('maxLevel');
    expect(
      equipBlock(
        {
          abilities: [
            [136, 10],
            [136, 15]
          ]
        },
        { ...mage, level: 21 }
      )
    ).toBeNull();
    expect(
      equipBlock(
        {
          abilities: [
            [28, 1],
            [28, -1]
          ]
        },
        { ...mage, antiMagic: true }
      )
    ).toBeNull();
  });

  it('refuses nothing on alignment while the roster has not said', () => {
    expect(equipBlock({ abilities: [[97, 0]] }, { ...mage, alignment: null })).toBeNull();
  });

  it('lets ClassOk name a class the ClassRest list leaves out', () => {
    const knife: EquipRestrictions = { classes: [1], abilities: [[59, 12]] };
    expect(equipBlock(knife, mage)).toBeNull();
    expect(equipBlock(knife, { ...mage, classId: 8 })?.kind).toBe('class');
  });

  it('refuses armour heavier than the class wears, unless the item names the class or race', () => {
    const plate: EquipRestrictions = { kind: 'armour', armour: { kind: 9 } };
    expect(equipBlock(plate, mage)).toEqual({ kind: 'armour', heaviest: 1, is: 9 });
    expect(equipBlock({ ...plate, races: [1] }, mage)).toBeNull();
    expect(equipBlock({ ...plate, classes: [12] }, mage)).toBeNull();
    // Cloth is what a Mage wears.
    expect(equipBlock({ kind: 'armour', armour: { kind: 1 } }, mage)).toBeNull();
  });

  it('reads the class weapon codes: 4 one-handed, 7 blunt, 9 none unnamed', () => {
    const weapon = (kind: number): EquipRestrictions => ({ kind: 'weapon', weapon: { kind } });
    const as = (weaponType: number): Wearer => ({ ...mage, weaponType });
    expect(equipBlock(weapon(3), as(4))).toEqual({ kind: 'weapon', is: 3 });
    expect(equipBlock(weapon(2), as(4))).toBeNull();
    expect(equipBlock(weapon(2), as(7))?.kind).toBe('weapon');
    expect(equipBlock(weapon(1), as(7))).toBeNull();
    expect(equipBlock(weapon(0), as(9))?.kind).toBe('weapon');
    expect(equipBlock({ ...weapon(0), classes: [12] }, as(9))).toBeNull();
    expect(equipBlock(weapon(3), as(8))).toBeNull();
  });

  it('refuses no kind to a class nothing has read', () => {
    const plate: EquipRestrictions = { kind: 'armour', armour: { kind: 9 } };
    expect(equipBlock(plate, UNKNOWN_WEARER)).toBeNull();
  });
});

describe('putting on what was just bought', () => {
  it('takes the weakest of a full ring kind off first, and the off-hand before a two-hander', () => {
    const pack = [
      carried({ name: 'silver ring' }),
      carried({ name: 'greataxe' }),
      worn('brass ring', 'Finger'),
      worn('copper ring', 'Finger'),
      worn('round shield', OFF_HAND)
    ];
    expect(
      wearPlan(
        [
          { name: 'silver ring', replaces: 'brass ring', hands: null },
          { name: 'greataxe', replaces: null, hands: 2 }
        ],
        pack
      )
    ).toEqual(['remove brass ring', 'wear silver ring', 'remove round shield', 'wear greataxe']);
  });

  it('asks nothing for an item the pack lacks or already wears', () => {
    const pack = [worn('leather cap', 'Head')];
    expect(
      wearPlan(
        [
          { name: 'leather cap', replaces: null, hands: null },
          { name: 'iron helm', replaces: null, hands: null }
        ],
        pack
      )
    ).toEqual([]);
  });
});

describe('what is in the weapon hand', () => {
  // Soul's `i`, 2026-11-28: `dragontooth trident (Two handed)` is the weapon hand.
  it('takes a two-hander the listing prints as Two handed', () => {
    const trident = worn('dragontooth trident', 'Two handed');
    expect(heldWeapon([worn('greathelm', 'Head'), trident])).toBe(trident);
  });

  it('takes a weapon the listing prints in the Weapon Hand', () => {
    const mace = worn('platinum mace', WEAPON_HAND);
    expect(heldWeapon([mace])).toBe(mace);
  });

  it('finds nothing in a hand nothing is listed in', () => {
    expect(heldWeapon([worn('greathelm', 'Head')])).toBeUndefined();
  });
});
