import { describe, expect, it } from 'vitest';

import {
  castWord,
  castsBare,
  castsOnOthers,
  castsOnSelf,
  cureGates,
  gatedCast,
  holdsMovement,
  hurtsEachTick,
  resolveSpell,
  sameSpell,
  servesOf,
  spellCost,
  spellServes,
  spellTargeting,
  stamped,
  stuns,
  type AbilityPairs,
  type CastableSpell
} from '../spellcraft';
import type { WorldSpell } from '../world';

/* Todo 58 and Festus, 2026-12-10: a cast thrown away unread spent nothing. */
describe('a gated cast the server threw away', () => {
  it('gives back the round and the caster’s own clock, once', () => {
    const calls: string[] = [];
    const gate = {
      mayCast: () => true,
      noteCast: () => calls.push('round spent'),
      noteFumbled: () => calls.push('round back')
    };
    const clock = new Map<string, number>([['bless', 100]]);
    const cast = gatedCast(gate, 'bless', () => stamped(clock, 'bless', 200));
    cast.onSent();
    expect(clock.get('bless')).toBe(200);
    cast.onFumbled();
    expect(clock.get('bless')).toBe(100);
    expect(calls).toEqual(['round spent', 'round back']);
    // A second fumble of the one send has no clock left to take back.
    clock.set('bless', 300);
    cast.onFumbled();
    expect(clock.get('bless')).toBe(300);
  });

  /* Rayzor, 2026-12-11: a heal the game refused kept its cooldown through the next round. */
  it('hands the gate what takes the caster’s clock back, for a cast the game refused', () => {
    const refunds: Array<() => void> = [];
    const gate = {
      mayCast: () => true,
      noteCast: (_spell: string, refund: () => void) => void refunds.push(refund),
      noteFumbled: () => {}
    };
    const clock = new Map<string, number>([['heal', 100]]);
    const cast = gatedCast(gate, 'heal', () => stamped(clock, 'heal', 200));
    cast.onSent();
    expect(clock.get('heal')).toBe(200);
    refunds[0]?.();
    expect(clock.get('heal')).toBe(100);
  });

  it('leaves a clock a later cast has set, and removes one that was unset', () => {
    const clock = new Map<string, number>();
    const first = stamped(clock, 'bless', 100);
    first();
    expect(clock.has('bless')).toBe(false);

    const earlier = stamped(clock, 'bless', 100);
    stamped(clock, 'bless', 200);
    earlier();
    expect(clock.get('bless')).toBe(200);
  });
});

/* The live `powers` listing's own rows (2026-09-01), quoted rather than invented. */
const book: CastableSpell[] = [
  { name: 'way of the tiger', short: 'tige' },
  { name: 'pressure points', short: 'pres' },
  { name: 'way of the mantis', short: 'mant' },
  { name: 'freshly learned', short: null }
];

describe('castWord', () => {
  it('resolves a whole name to the listing’s short word, whatever the case', () => {
    expect(castWord('pressure points', book)).toBe('pres');
    expect(castWord('Way of the Tiger', book)).toBe('tige');
  });

  it('keeps a configured abbreviation, spelled as the listing spells it', () => {
    expect(castWord('PRES', book)).toBe('pres');
  });

  it('asks the realm table when the listing has not arrived or names no short', () => {
    const realm = (name: string): string | null =>
      name.toLowerCase() === 'minor healing' ? 'mihe' : null;
    expect(castWord('minor healing', null, realm)).toBe('mihe');
    // Known to the listing but unabbreviated there — the level-up append.
    const taught = (name: string): string | null =>
      name.toLowerCase() === 'freshly learned' ? 'fres' : null;
    expect(castWord('freshly learned', book, taught)).toBe('fres');
  });

  it('sends a name neither source can shorten as typed — the server’s refusal is the honest failure', () => {
    expect(castWord('unheard of', book)).toBe('unheard of');
    expect(castWord('freshly learned', book)).toBe('freshly learned');
    expect(castWord('  pres  ', null)).toBe('pres');
  });
});

/* The shipped realm's own rows, quoted rather than invented. */
const curePoison: AbilityPairs = [
  [20, 0],
  [73, 19],
  [122, 794],
  [122, 798]
];
const cureBlindness: AbilityPairs = [[73, 107]];
const cureDisease: AbilityPairs = [
  [122, 992],
  [122, 294],
  [122, 362]
];
const magicMissile: AbilityPairs = [[17, 0]];
/* `freedom` (70) and `cure paralysis` (160) state this pair and nothing else. */
const freedom: AbilityPairs = [[81, 0]];
/* `remove bonds` (447), the diamond-studded ring's cast: the mark beside its message. */
const removeBonds: AbilityPairs = [
  [81, 0],
  [120, 1348]
];
const minorHealing: AbilityPairs = [
  [18, 0],
  [108, 0]
];

describe('cureGates', () => {
  it('marks poison from CurePoison or DispellMagic→Poison, blindness from DispellMagic→BlindUser', () => {
    expect(cureGates([curePoison, magicMissile])).toEqual({
      poison: true,
      blindness: false,
      disease: true,
      freedom: false
    });
    expect(cureGates([cureBlindness])).toEqual({
      poison: false,
      blindness: true,
      disease: false,
      freedom: false
    });
    // antidote's marks without the direct CurePoison row still say poison.
    expect(cureGates([[[73, 19]]])).toEqual({
      poison: true,
      blindness: false,
      disease: false,
      freedom: false
    });
  });

  it('opens disease only through the negative gate — any RemovesSpell carrier', () => {
    expect(cureGates([cureDisease]).disease).toBe(true);
    expect(cureGates([magicMissile, minorHealing]).disease).toBe(false);
  });

  /*
   * `Freedom` (81): `Spell.cs` strips every active effect whose spell carries
   * `HoldPerson` — the one test `CheckForHoldPerson` makes — so the mark is the
   * cure for exactly what `held` records. Whatever its value: all eight rows
   * state zero.
   */
  it('opens freedom on the realm’s Freedom mark, and on nothing else', () => {
    expect(cureGates([freedom]).freedom).toBe(true);
    expect(cureGates([magicMissile, removeBonds]).freedom).toBe(true);
    expect(cureGates([curePoison, cureBlindness, cureDisease, minorHealing]).freedom).toBe(false);
  });

  it('closes every gate on an empty book and opens them all for a spell the realm cannot name', () => {
    expect(cureGates([])).toEqual({
      poison: false,
      blindness: false,
      disease: false,
      freedom: false
    });
    // One unnameable spell means the realm cannot say, and unknown never disables.
    expect(cureGates([magicMissile, undefined])).toEqual({
      poison: true,
      blindness: true,
      disease: true,
      freedom: true
    });
  });
});

describe('spellServes', () => {
  it('says a Freedom-marked row serves a hold, and a heal or a cure for poison does not', () => {
    expect(spellServes(freedom).held).toBe(true);
    expect(spellServes(removeBonds).held).toBe(true);
    expect(spellServes(minorHealing)).toMatchObject({ hp: true, held: false });
    expect(spellServes(curePoison)).toMatchObject({ poisoned: true, held: false });
    // Unknown serves nothing on the offering side.
    expect(spellServes(undefined).held).toBe(false);
  });
});

/*
 * Everything is an entity: what crosses to a caster is the realm's row, not a
 * field off it. Three callbacks used to carry three projections of one row, so
 * a module that needed a fourth fact — what the cast costs — could not ask.
 */
describe('resolveSpell', () => {
  const book: CastableSpell[] = [
    { name: 'pressure points', short: 'pres' },
    { name: 'freshly learned', short: null }
  ];
  const owl = { id: 37, name: 'way of the owl', short: 'owl', mana: 2, level: 3 };
  const realm = (name: string) => (name.toLowerCase() === 'way of the owl' ? owl : null);

  it('carries the realm row, not just the word off it', () => {
    const found = resolveSpell('way of the owl', book, realm);
    expect(found.word).toBe('owl');
    expect(found.realm?.mana).toBe(2);
    expect(found.realm?.level).toBe(3);
  });

  /* The listing is this character's own word on what it can cast; the realm
     table is what the shipped data says about everybody's. Both, or neither. */
  it('carries the listing entry where the character knows the spell', () => {
    expect(resolveSpell('pres', book, realm).known?.name).toBe('pressure points');
    expect(resolveSpell('pres', book, realm).realm).toBeNull();
  });

  it('knows nothing about a name neither source has, and sends it as typed', () => {
    const found = resolveSpell('unheard of', book, realm);
    expect(found.word).toBe('unheard of');
    expect(found.known).toBeNull();
    expect(found.realm).toBeNull();
  });

  it('resolves the same word castWord does', () => {
    for (const name of ['pressure points', 'PRES', 'freshly learned', 'unheard of', '  pres  ']) {
      expect(resolveSpell(name, book, realm).word).toBe(
        castWord(name, book, (n) => realm(n)?.short ?? null)
      );
    }
  });

  it('asks the realm nothing for an empty configuration', () => {
    let asked = 0;
    const found = resolveSpell('   ', book, (name) => {
      asked += 1;
      return realm(name);
    });
    expect(found.word).toBe('');
    expect(found.realm).toBeNull();
    expect(asked).toBe(0);
  });
});

/*
 * What a cast costs, so a caster can refuse one it cannot pay for rather than
 * having the server say so out loud in the room.
 */
describe('spellCost', () => {
  const owl = { id: 37, name: 'way of the owl', short: 'owl', mana: 2, level: 3 };
  const realm = (name: string) => (name.toLowerCase().startsWith('way') ? owl : null);

  it("prefers the character's own listing to the realm table", () => {
    const book: CastableSpell[] = [{ name: 'way of the owl', short: 'owl', cost: 9 }];
    expect(spellCost(resolveSpell('way of the owl', book, realm))).toBe(9);
  });

  /* A row learned from the level-up line has only a name, so its cost is null
     and the realm table answers behind it. */
  it('falls through to the realm when the listing states no cost', () => {
    const book: CastableSpell[] = [{ name: 'way of the owl', short: 'owl', cost: null }];
    expect(spellCost(resolveSpell('way of the owl', book, realm))).toBe(2);
  });

  it('answers null for a spell neither source has priced', () => {
    expect(spellCost(resolveSpell('unheard of', [], realm))).toBeNull();
  });
});

/*
 * Who a spell may be cast on, from `Spells.Targets`.
 *
 * The readings are stated in `spellTargeting`'s own comment, derived from the
 * learnable rows of both engines. These are the two decisions that fall out of
 * it — which field offers a spell, and whether a cast names its target.
 */
describe('spellTargeting', () => {
  it('reads the realm’s own numbers', () => {
    // `way of the swan` / `magic armour` — the caster alone.
    expect(spellTargeting(1)).toBe('self');
    // `minor healing` / `bless` — self or another.
    expect(spellTargeting(2)).toBe('friendly');
    // `healing rain` / `holy aura` — everyone friendly at once.
    expect(spellTargeting(13)).toBe('party');
    expect(spellTargeting(8)).toBe('enemy');
    expect(spellTargeting(12)).toBe('enemies');
    expect(spellTargeting(4)).toBe('creature');
  });

  /*
   * Absent is `unknown` and never `self`: reading a spell the realm cannot
   * name as `self` would make `castsBare` true, so a party heal would go out
   * with the member's name dropped and land on the caster instead of the
   * person who is dying.
   */
  it('answers unknown for anything it cannot read, absence included', () => {
    expect(spellTargeting(undefined)).toBe('unknown');
    expect(spellTargeting(null)).toBe('unknown');
    expect(spellTargeting(97)).toBe('unknown');
  });

  /*
   * GitHub #17: `annointed hands` is Targets 0, the server's `User`. A bare
   * `anno` is answered `You must specify a target for that spell!`, and the
   * caster's own name heals nobody either (the user, 2026-12-17).
   */
  it('reads zero as another player, kept out of the self field', () => {
    expect(spellTargeting(0)).toBe('player');
    expect(castsOnSelf('player')).toBe(false);
    expect(castsOnOthers('player')).toBe(true);
    expect(castsBare('player')).toBe(false);
  });

  /* A picker must never empty itself on the client's own ignorance. */
  it('offers an unreadable spell to both fields', () => {
    expect(castsOnSelf('unknown')).toBe(true);
    expect(castsOnOthers('unknown')).toBe(true);
  });

  it('keeps a self-only spell out of the party field and nowhere else', () => {
    expect(castsOnSelf('self')).toBe(true);
    expect(castsOnOthers('self')).toBe(false);
    expect(castsOnSelf('friendly')).toBe(true);
    expect(castsOnOthers('friendly')).toBe(true);
  });

  it('offers neither field a spell aimed at something hostile', () => {
    for (const targeting of ['enemy', 'enemies', 'creature', 'other'] as const) {
      expect(castsOnSelf(targeting)).toBe(false);
      expect(castsOnOthers(targeting)).toBe(false);
    }
  });

  /*
   * `healing rain` reaches everybody friendly in the room and the `Cast`
   * command has nowhere to put a name on one; a single-target friendly spell
   * takes the name.
   */
  it('drops the target word only where the realm says the spell is room-wide', () => {
    expect(castsBare('party')).toBe(true);
    expect(castsBare('self')).toBe(true);
    expect(castsBare('friendly')).toBe(false);
    expect(castsBare('unknown')).toBe(false);
  });
});

/*
 * `ActionFigure.CheckForHoldPerson` asks one question — does any active spell
 * grant `HoldPerson` — and refuses the move if so. So the ability row is the
 * whole definition, and the 60 spells of the shipped realm that carry it are
 * the list; `abilities-realm.test.ts` asserts that against the real data.
 */
describe('holdsMovement', () => {
  it('reads the ability the server refuses a move on', () => {
    expect(holdsMovement({ abilities: [[74, 1]] })).toBe(true);
    // Beside others, in any position: a spell states several rows.
    expect(
      holdsMovement({
        abilities: [
          [1, 20],
          [74, 1],
          [19, 3]
        ]
      })
    ).toBe(true);
  });

  it('does not read a spell that only lasts a while', () => {
    expect(holdsMovement({ abilities: [[3, 10]] })).toBe(false);
    expect(holdsMovement({ abilities: [] })).toBe(false);
  });

  /*
   * A realm that does not say is not a realm that says no — but it answers
   * false all the same, because an unstated hold must never stand a walk
   * still. What catches those is the refusal on the wire: see
   * `Holds.onsetAnsweredStep`.
   */
  it('answers false for a realm that states nothing, and for no spell at all', () => {
    expect(holdsMovement({})).toBe(false);
    expect(holdsMovement(null)).toBe(false);
    expect(holdsMovement(undefined)).toBe(false);
  });
});

/* Paradigm's rows, from `resources/world/paradigm.jsonl.gz` (2026-12-09). */
describe('stuns', () => {
  it('is confusion at 100%, a 0 taking the spell’s power', () => {
    expect(
      stuns({
        abilities: [
          [71, 0],
          [101, 56]
        ],
        power: [100, 100]
      })
    ).toBe(true);
    expect(stuns({ abilities: [[71, 100]] })).toBe(true);
  });

  it('is not confusion that only sometimes throws a command away', () => {
    expect(stuns({ abilities: [[71, 50]], power: [5, 5] })).toBe(false);
    expect(stuns({ abilities: [[71, 0]], power: [50, 60] })).toBe(false);
    expect(stuns({ abilities: [[74, 1]], power: [100, 100] })).toBe(false);
    expect(stuns(null)).toBe(false);
  });
});

/* Todo 829: Blessings, AutoInvoke and AttackSpells share one same-spell check. */
describe('sameSpell', () => {
  const listed: CastableSpell[] = [
    { name: 'bless', short: 'bles' },
    { name: 'pressure points', short: 'pres' }
  ];
  const realm = (name: string): WorldSpell | null =>
    ({
      bless: { id: 14, name: 'bless', short: 'bles' },
      bles: { id: 14, name: 'bless', short: 'bles' },
      'protection from evil': { id: 9, name: 'protection from evil', short: 'prev' },
      prev: { id: 9, name: 'protection from evil', short: 'prev' },
      'blessed light': { id: 40, name: 'blessed light', short: 'blig' },
      // Two spells the realm gives one short, and a spell it renamed.
      'resist cold': { id: 6, name: 'resist cold', short: 'rcol' },
      'ice shield': { id: 7, name: 'ice shield', short: 'rcol' },
      'unholy aura': { id: 50, name: 'vile ward', short: 'vwar' },
      'vile ward': { id: 50, name: 'vile ward', short: 'vwar' }
    })[name.trim().toLowerCase()] ?? null;

  it.each([
    ['bless', 'bless', true],
    ['BLESS ', 'bless', true],
    // The short word the book lists, and the whole name the server prints.
    ['bles', 'bless', true],
    ['pres', 'pressure points', true],
    // The realm's short name with no book at all.
    ['prev', 'protection from evil', true],
    // Same first letters, another spell.
    ['bless', 'blessed light', false],
    ['bles', 'blessed light', false],
    ['pressure points', 'protection from evil', false],
    ['resist cold', 'ice shield', false],
    ['unholy aura', 'vile ward', true]
  ])('%s and %s: %s', (a, b, same) => {
    expect(sameSpell(a, b, listed, realm)).toBe(same);
    expect(sameSpell(b, a, listed, realm)).toBe(same);
  });

  it('falls back to the words where nothing names either', () => {
    expect(sameSpell('mystery', 'Mystery', null)).toBe(true);
    expect(sameSpell('mystery', 'myst', null)).toBe(false);
  });
});

/*
 * A drain hurts the target and heals the caster: `DrainLife` on the row, or a
 * hit whose `EndCast` heals, as the mudrev realm's `necromantic storm` does
 * (fatavatar, 2026-09-28; todo 841).
 */
describe('spellServes drains', () => {
  const heals: AbilityPairs = [[18, 0]];
  const linked = (id: number): AbilityPairs | undefined =>
    id === 1501 ? heals : id === 108 ? [[115, 0]] : undefined;

  it('reads DrainLife on the row', () => {
    expect(
      spellServes([
        [8, 0],
        [108, 0]
      ]).drains
    ).toBe(true);
  });

  it('follows a hit to an EndCast heal, and only through the lookup', () => {
    const storm: AbilityPairs = [
      [17, 0],
      [120, 108],
      [151, 1501]
    ];
    expect(spellServes(storm, linked).drains).toBe(true);
    expect(spellServes(storm).drains).toBe(false);
  });

  it('is no drain when the EndCast heals nothing, or nothing is hit', () => {
    expect(
      spellServes(
        [
          [17, 0],
          [151, 108]
        ],
        linked
      ).drains
    ).toBe(false);
    expect(
      spellServes(
        [
          [115, 0],
          [151, 1501]
        ],
        linked
      ).drains
    ).toBe(false);
  });
});

// Paradigm's rows (resources/world/paradigm.jsonl.gz, read 2026-11-28), Rayzor's priest book.
describe('servesOf attacks and blessings', () => {
  const row = (spell: Omit<WorldSpell, 'id'>): WorldSpell => ({ id: 1, ...spell });
  const noLink = (): null => null;
  const uses = (spell: Omit<WorldSpell, 'id'>) => {
    const { attacks, attacksRoom, blesses } = servesOf(row(spell), noLink);
    return { attacks, attacksRoom, blesses };
  };

  it('offers a spell that wounds one monster as an attack', () => {
    expect(
      uses({
        name: 'searing light',
        targets: 8,
        abilities: [
          [17, 0],
          [23, 0],
          [120, 4007]
        ],
        power: [40, 75]
      })
    ).toEqual({ attacks: true, attacksRoom: false, blesses: false });
    expect(
      uses({
        name: 'turn undead',
        targets: 4,
        abilities: [
          [1, 0],
          [23, 0]
        ],
        power: [12, 15]
      })
    ).toEqual({ attacks: true, attacksRoom: false, blesses: false });
  });

  it('offers a spell that wounds the room as a room attack', () => {
    expect(
      uses({
        name: 'fireball',
        targets: 12,
        abilities: [
          [17, 0],
          [120, 100]
        ],
        power: [26, 40]
      })
    ).toEqual({ attacks: false, attacksRoom: true, blesses: false });
  });

  it('offers a lasting spell on a friend as a blessing, never as an attack', () => {
    const prev: Omit<WorldSpell, 'id'> = {
      name: 'protection from evil',
      duration: 50,
      targets: 2,
      abilities: [
        [24, 0],
        [111, 0],
        [115, 8541],
        [122, 20],
        [122, 21],
        [122, 108]
      ]
    };
    expect(uses(prev)).toEqual({
      attacks: false,
      attacksRoom: false,
      blesses: true
    });
    expect(
      uses({ name: 'chant', duration: 40, targets: 13, abilities: [[22, 0]], power: [3, 3] })
    ).toEqual({ attacks: false, attacksRoom: false, blesses: true });
  });

  it('offers a heal, a hold or a curse as neither', () => {
    const none = { attacks: false, attacksRoom: false, blesses: false };
    expect(
      uses({ name: 'minor healing', targets: 2, abilities: [[18, 0]], power: [2, 8] })
    ).toEqual(none);
    expect(
      uses({
        name: 'hold person',
        duration: 4,
        targets: 8,
        abilities: [[74, 0]],
        power: [100, 100]
      })
    ).toEqual(none);
    expect(
      uses({
        name: 'greater curse',
        duration: 40,
        targets: 8,
        abilities: [
          [22, 0],
          [52, 0]
        ]
      })
    ).toEqual(none);
  });
});

// Paradigm's rows (resources/world/paradigm.jsonl.gz), Rayzor on OCI 2026-11-07.
describe('a spell that takes health every tick', () => {
  it('is a lasting spell that wounds: rotting flesh, spits, a drain, a negative heal', () => {
    expect(
      hurtsEachTick({
        abilities: [
          [1, 0],
          [115, 90]
        ],
        duration: 10,
        power: [6, 6]
      })
    ).toBe(true);
    expect(
      hurtsEachTick({
        abilities: [
          [19, 1],
          [1, 1]
        ],
        duration: 10,
        power: [-5, -5]
      })
    ).toBe(true);
    expect(hurtsEachTick({ abilities: [[8, 0]], duration: 7, power: [2, 10] })).toBe(true);
    expect(hurtsEachTick({ abilities: [[18, -2]], duration: 7 })).toBe(true);
  });

  it('is not a spell that lands once, a heal, or a row the realm does not state', () => {
    expect(hurtsEachTick({ abilities: [[1, 0]], power: [20, 40] })).toBe(false);
    expect(hurtsEachTick({ abilities: [[18, 0]], duration: 10, power: [5, 10] })).toBe(false);
    expect(hurtsEachTick({ abilities: [[2, 10]], duration: 30 })).toBe(false);
    expect(hurtsEachTick(null)).toBe(false);
  });
});
