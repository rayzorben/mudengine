import { describe, expect, it } from 'vitest';

import { AttackSpells, type Action } from '../AttackSpells';
import { t } from '../../app/i18n';
import { notesOf } from '../../app/copyMatch';
import type { Block } from '../../../shared/blocks';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import { NO_EFFECTS_KEPT, type InstantSpellLore } from '../../../shared/lore';
import type { RealmFamily } from '../../../shared/realm';
import { statedBasis } from '../../../shared/stated';
import type { WorldSpell } from '../../../shared/world';

function block(type: string, groups: Record<string, string> = {}): Block {
  return { seq: 1, at: 0, type, domain: 'combat', groups, text: '', confidence: 1 } as Block;
}

const cast = (spell: string): Action => ({ kind: 'spell', spell, area: false, by: 'module' });

/** One of the server's own repeats of a combat spell, as the wire prints it: a blow. */
const repeat = (spell: string) =>
  block('user-hits', { attacker: 'You', line: `cast ${spell} at tall kobold thief`, damage: '15' });

function unit(): { spells: AttackSpells; notices: string[] } {
  const notices: string[] = [];
  const spells = new AttackSpells(
    { ...DEFAULT_CONFIG.automation.spells, attack: 'harm', autoChoose: false, minMana: 0 },
    { notice: (message) => notices.push(message) },
    () => null,
    () => ({ combat: null, magery: null, crits: 0, family: null })
  );
  return { spells, notices };
}

/*
 * 816's review, taken in 818: every cast into a fight is answered `*Combat
 * Off*` first (`BreakCombat(true)`, `Player.cs:6083`), so a spell re-sent
 * while the server still repeats it has the repeats arriving ahead of its
 * answer. A confirmation there is a repeat, and learning the spell instant
 * from it was the latent misread.
 */
describe('what answers a cast sent while the server repeats a spell', () => {
  /** Every notice that says a spell is instant, whichever way it was learned. */
  const INSTANT_VERDICTS = [
    'automation.combat.spellInstant',
    'automation.combat.spellInstantUnkept',
    'automation.combat.spellInstantRemembered'
  ];

  it('does not take the repeat ahead of its Off for the answer', () => {
    const { spells, notices } = unit();
    spells.sent(cast('harm'));
    spells.heard(block('combat-status', { status: 'Engaged' }), null);
    spells.sent(cast('harm'));
    spells.heard(repeat('harm'), null);
    // No instant verdict of any kind, for any spell: the repeat answers nothing.
    expect(notesOf(notices, ...INSTANT_VERDICTS)).toEqual([]);
  });

  it('reads what follows the Off as the answer (the control)', () => {
    const { spells, notices } = unit();
    spells.sent(cast('harm'));
    spells.heard(block('combat-status', { status: 'Engaged' }), null);
    spells.sent(cast('hold person'));
    spells.heard(block('combat-status', { status: 'Off' }), null);
    spells.heard(
      block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' }),
      null
    );
    expect(notices).toContain(t('automation.combat.spellInstantUnkept', { spell: 'hold person' }));
    // And the matcher the test above relies on finds it, and only it.
    expect(notesOf(notices, ...INSTANT_VERDICTS)).toEqual([
      t('automation.combat.spellInstantUnkept', { spell: 'hold person' })
    ]);
  });

  it('reads a confirmation out of a fight as the answer, as before', () => {
    const { spells, notices } = unit();
    spells.sent(cast('hold person'));
    spells.heard(
      block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' }),
      null
    );
    expect(notices).toContain(t('automation.combat.spellInstantUnkept', { spell: 'hold person' }));
  });
});

/*
 * Todo 131: a fizzle reaches this unit now (`TryInvokeSpell`, `Player.cs:6250`).
 * Before any engagement it is the roll an instant spell makes at the cast,
 * unless the player's cast of the same spell is owed: then it may be theirs.
 */
describe('a fizzle before any engagement', () => {
  const fizzle = (spell: string) => block('spell-failed', { spell });
  const known: CharacterState = {
    ...EMPTY_CHARACTER,
    spellbook: [{ name: 'hold person', short: 'hold', level: 1, cost: 1 }]
  };
  const INSTANT = t('automation.combat.spellInstant', { spell: 'hold person' });

  it('says the awaited spell is instant', () => {
    const { spells, notices } = unit();
    spells.sent(cast('hold person'));
    spells.heard(fizzle('hold person'), known);
    expect(notices).toContain(INSTANT);
  });

  it("learns nothing while the player's cast of the same spell is owed", () => {
    const { spells, notices } = unit();
    spells.sent(cast('hold person'));
    spells.castTyped('hold kobold', known);
    expect(spells.playerCastOwed).toBe('hold');
    spells.heard(fizzle('hold person'), known);
    // Owed until the fizzle, which answers it and lets the fight go on (the control is above).
    expect(notices).not.toContain(INSTANT);
    expect(spells.playerCastOwed).toBeNull();
  });
});

/*
 * Todo 820, on review: what the wire taught is kept for the whole realm, so
 * the name it is kept under is the listing's, or the realm row's only where
 * the row matched the whole name. `word` is exalted, tainted and balanced
 * word in the shipped data, and the realm's lookup answers the first.
 */
describe('the name an instant spell is kept under for the realm', () => {
  const exalted: WorldSpell = { id: 1, name: 'exalted word', short: 'word' };
  const kept = (): InstantSpellLore & { held: Set<string> } => {
    const held = new Set<string>();
    return {
      held,
      isInstantSpell: (spell) => held.has(spell),
      observeInstantSpell: (spell) => void held.add(spell),
      forgetInstantSpell: (spell) => void held.delete(spell)
    };
  };
  const answered = (spells: AttackSpells, spell: string, book: CharacterState['spellbook']) => {
    spells.sent(cast('word'));
    spells.heard(
      block('spell-cast', { caster: 'You', spell, target: 'tall kobold thief' }),
      book === null ? null : { ...EMPTY_CHARACTER, spellbook: book }
    );
  };
  const withLore = (lore: InstantSpellLore) => {
    const notices: string[] = [];
    const spells = new AttackSpells(
      { ...DEFAULT_CONFIG.automation.spells, attack: 'word', autoChoose: false, minMana: 0 },
      { notice: (message) => notices.push(message) },
      (name) => (name === 'word' || name === 'exalted word' ? exalted : null),
      () => ({ combat: null, magery: null, crits: 0, family: null }),
      { ...NO_EFFECTS_KEPT, ...lore }
    );
    return { spells, notices };
  };

  it('keeps nothing under a short word the realm guessed at, and says so', () => {
    const lore = kept();
    const { spells, notices } = withLore(lore);
    answered(spells, 'word', null);
    expect(lore.held.size).toBe(0);
    expect(notices).toContain(t('automation.combat.spellInstantUnkept', { spell: 'word' }));
  });

  it('keeps the listing’s name for the same word (the control)', () => {
    const lore = kept();
    const { spells } = withLore(lore);
    const book = [{ name: 'tainted word', short: 'word', level: 1, cost: 1 }];
    answered(spells, 'tainted word', book);
    expect([...lore.held]).toEqual(['tainted word']);
  });

  it('forgets a spell held instant once its cast is answered with an engagement', () => {
    const lore = kept();
    lore.held.add('tainted word');
    const { spells, notices } = withLore(lore);
    const book = [{ name: 'tainted word', short: 'word', level: 1, cost: 1 }];
    const state = { ...EMPTY_CHARACTER, spellbook: book };
    // The round's cast of a spell held instant, read back and said.
    spells.heard(block('status-line'), state);
    expect(
      spells.change(state, { name: 'kobold', entity: null, remaining: null }, 'a', 'a')
    ).not.toBe(null);
    expect(notices).toContain(t('automation.combat.spellInstantRemembered', { spell: 'word' }));
    spells.sent(cast('word'));
    spells.heard(block('combat-status', { status: 'Off' }), state);
    spells.heard(block('combat-status', { status: 'Engaged' }), state);
    expect(lore.held.size).toBe(0);
    expect(notices).toContain(t('automation.combat.spellNotInstant', { spell: 'word' }));
  });
});

/*
 * Todo 828: MegaMUD breaks an area spell that has finished the room on stock
 * realms only; GreaterMUD's `DoMagicRound` breaks it itself (`Player.cs:6391`).
 * Issue 38: a move carries it into the next room on any realm.
 */
describe('breaking an area spell with nothing left to cast it at', () => {
  const monster = (name: string): RoomOccupant => ({
    name,
    kind: 'mob',
    disposition: null,
    uncertain: false,
    costly: 'never',
    charmed: false,
    petrified: false,
    hidden: false,
    free: false
  });
  const room = (...occupants: RoomOccupant[]): CharacterState => ({
    ...EMPTY_CHARACTER,
    room: { ...EMPTY_CHARACTER.room, occupants }
  });
  const area: Action = { kind: 'spell', spell: 'fireball', area: true, by: 'module' };

  function repeating(
    family: RealmFamily | null,
    action: Action = area,
    takenOn: (state: CharacterState) => readonly RoomOccupant[] = () => []
  ): AttackSpells {
    const spells = new AttackSpells(
      { ...DEFAULT_CONFIG.automation.spells, areaAttack: 'fireball', minMana: 0 },
      {},
      () => null,
      () => ({ combat: null, magery: null, crits: 0, family }),
      undefined,
      undefined,
      undefined,
      takenOn
    );
    spells.sent(action);
    return spells;
  }

  const two = room(monster('war dog'), monster('war dog'));
  const one = room(monster('war dog'));
  const none = room();

  it('breaks once when the last monster goes on a MajorMUD realm', () => {
    const spells = repeating('majormud');
    expect(spells.breakArea(two, one)).toBe(null);
    const stop = spells.breakArea(one, none);
    expect(stop?.command).toBe('break');
    expect(stop?.reason).toBe(t('automation.combat.reasonBreakEmptyRoom', { spell: 'fireball' }));
    // The break's send ends what the server repeats.
    spells.fightEnded();
    expect(spells.breakArea(one, none)).toBe(null);
  });

  it('sends nothing while a monster is left (the control)', () => {
    const spells = repeating('majormud');
    expect(spells.breakArea(two, one)).toBe(null);
    expect(spells.breakWanted(one)).toBe(false);
    expect(spells.breakWanted(none)).toBe(true);
  });

  it('leaves a GreaterMUD realm, an unknown one and a single-target spell alone', () => {
    expect(repeating('greatermud').breakArea(one, none)).toBe(null);
    expect(repeating(null).breakArea(one, none)).toBe(null);
    expect(repeating('majormud', cast('harm')).breakArea(one, none)).toBe(null);
    expect(repeating('majormud', { ...area, by: 'player' }).breakArea(one, none)).toBe(null);
    // A move into an empty room: the server ends the fight on its own.
    const elsewhere = { ...none, room: { ...none.room, name: 'Dark Alley' } };
    expect(repeating('majormud').breakArea(one, elsewhere)).toBe(null);
  });

  /*
   * Issue 38 (Silvermere, 2027-01-02): Alanon's earthquake failed at the
   * Entrance, followed the leader south, and the server cast it on the next
   * round at an aged titan the player had set to never attack.
   */
  it('breaks a room spell a move carried into a room with nothing it is cast for', () => {
    const titan = monster('aged titan');
    const throne: CharacterState = {
      ...EMPTY_CHARACTER,
      room: { ...EMPTY_CHARACTER.room, name: 'Ancient Keep, Throne Room', occupants: [titan] }
    };
    const stop = repeating('majormud').breakArea(two, throne);
    expect(stop?.command).toBe('break');
    expect(stop?.reason).toBe(t('automation.combat.reasonBreakCarried', { spell: 'fireball' }));
    expect(stop?.stillWanted(throne)).toBe(true);
    // GreaterMUD's `EnteringRoom` breaks nothing either.
    expect(repeating('greatermud').breakArea(two, throne)?.command).toBe('break');
    // The control: a titan the attack choice takes on keeps the spell going.
    expect(repeating('majormud', area, () => [titan]).breakArea(two, throne)).toBe(null);
    expect(repeating('majormud', { ...area, by: 'player' }).breakArea(two, throne)).toBe(null);
  });
});

/*
 * Rayzor, 2026-10-05: `harm` is `AffectsLivingOnly` and every zombie row is
 * `NonLiving`, so the server answers `Your spell has no effect on big zombie.`
 * and breaks the fight. The world database says so before the cast.
 */
describe('a spell the world database says has no effect', () => {
  const harm: WorldSpell = { id: 12, name: 'harm', level: 1, targets: 8, abilities: [[108, 0]] };
  const hammer: WorldSpell = {
    id: 16,
    name: 'spiritual hammer',
    short: 'hamm',
    level: 4,
    targets: 8
  };
  const book = [
    { name: 'harm', short: 'harm', level: 1, cost: 1 },
    { name: 'spiritual hammer', short: 'hamm', level: 4, cost: 2 }
  ];
  const fighting: CharacterState = {
    ...EMPTY_CHARACTER,
    spellbook: book,
    vitals: { ...EMPTY_CHARACTER.vitals, mana: 20, manaMax: 22, manaType: 'MA' }
  };
  const zombie = (nonLiving: boolean | null) => ({
    name: 'big zombie',
    entity: {
      name: 'zombie',
      rawName: 'big zombie',
      source: 'hybrid' as const,
      charmed: false,
      petrified: false,
      disposition: 'hostile' as const,
      uncertain: false,
      costly: 'never' as const,
      nature: { nonLiving, animal: false, undead: true, spellImmunity: [0, 0] as const }
    },
    remaining: null
  });
  const unit = (fallback: string) => {
    const notices: string[] = [];
    const kinds: unknown[] = [];
    const spells = new AttackSpells(
      {
        ...DEFAULT_CONFIG.automation.spells,
        attack: 'harm',
        attackFallback: fallback,
        autoChoose: false,
        minMana: 0
      },
      {
        notice: (message, kind) => {
          notices.push(message);
          kinds.push(kind);
        }
      },
      (name) =>
        name === 'harm' ? harm : name === 'spiritual hammer' || name === 'hamm' ? hammer : null,
      () => ({ combat: null, magery: null, crits: 0, family: null })
    );
    return { spells, notices, kinds };
  };

  it('opens with the attack verb rather than the configured spell, and says why', () => {
    const { spells, notices, kinds } = unit('');
    expect(spells.opening(fighting, zombie(true), 'in the room', 'a')).toBeNull();
    expect(notices).toEqual([
      t('automation.combat.spellNoEffectKnown', { spell: 'harm', target: 'big zombie' })
    ]);
    expect(kinds).toEqual(['attack-spell']);
    // Said once for the fight, however often it is asked.
    expect(spells.opening(fighting, zombie(true), 'in the room', 'a')).toBeNull();
    expect(notices).toHaveLength(1);
  });

  it('says it once per monster for the connection', () => {
    const { spells, notices } = unit('');
    expect(spells.opening(fighting, zombie(true), 'in the room', 'a')).toBeNull();
    spells.fightEnded();
    // Still ruled out on the next fight with one, without saying it again.
    expect(spells.opening(fighting, zombie(true), 'in the room', 'a')).toBeNull();
    expect(notices).toHaveLength(1);
    // Another spawn of the row is the same monster, whatever word it wears (2026-10-22).
    expect(
      spells.opening(fighting, { ...zombie(true), name: 'small zombie' }, 'in the room', 'a')
    ).toBeNull();
    expect(notices).toHaveLength(1);
    // Another monster is said once in its turn.
    const ghoul = {
      ...zombie(true),
      name: 'ghoul',
      entity: { ...zombie(true).entity, name: 'ghoul' }
    };
    expect(spells.opening(fighting, ghoul, 'in the room', 'a')).toBeNull();
    expect(notices).toEqual([
      t('automation.combat.spellNoEffectKnown', { spell: 'harm', target: 'big zombie' }),
      t('automation.combat.spellNoEffectKnown', { spell: 'harm', target: 'ghoul' })
    ]);
    // A new connection says it again.
    spells.reset();
    expect(spells.opening(fighting, zombie(true), 'in the room', 'a')).toBeNull();
    expect(notices).toHaveLength(3);
  });

  it('casts the fallback instead where one is set', () => {
    const { spells } = unit('hamm');
    const opening = spells.opening(fighting, zombie(true), 'in the room', 'a');
    expect(opening?.command).toBe('hamm big zombie');
    expect(opening?.decision).toBe('spell-opener');
  });

  it('casts it where the rows disagree, and on the living (the control)', () => {
    expect(unit('').spells.opening(fighting, zombie(null), 'in the room', 'a')?.command).toBe(
      'harm big zombie'
    );
    expect(unit('').spells.opening(fighting, zombie(false), 'in the room', 'a')?.command).toBe(
      'harm big zombie'
    );
  });
});

/*
 * Todo 54: the server runs one attack type a round, so a spell cast at a
 * monster the round's melee is expected to finish is mana spent on a kill the
 * swing makes anyway.
 */
describe('a spell held back while the melee round is expected to finish the monster', () => {
  const harm: WorldSpell = { id: 12, name: 'harm', level: 1, targets: 8, power: [5, 10] };
  const base: CharacterState = {
    ...EMPTY_CHARACTER,
    spellbook: [{ name: 'harm', short: 'harm', level: 1, cost: 1 }],
    vitals: { ...EMPTY_CHARACTER.vitals, mana: 20, manaMax: 22, manaType: 'MA' }
  };
  // `st a`'s row for the plain attack: two blows of 10 that every armour lets through.
  const armed: CharacterState = {
    ...base,
    stated: [
      {
        against: null,
        healthRegen: null,
        restingRegen: null,
        baseManaRegen: null,
        manaRegen: null,
        versusEvil: null,
        versusGood: null,
        protectionFromEvil: null,
        dodge: null,
        rounds: {
          attack: {
            swings: 2,
            accuracy: 200,
            min: 10,
            max: 10,
            crits: null,
            quickCrits: null,
            perRound: 20
          }
        },
        printed: null,
        basis: statedBasis(base)
      }
    ]
  };
  const kobold = (remaining: number | null) => ({ name: 'kobold', entity: null, remaining });
  const unit = (family: RealmFamily | null = 'greatermud') => {
    const notices: string[] = [];
    const kinds: unknown[] = [];
    const spells = new AttackSpells(
      { ...DEFAULT_CONFIG.automation.spells, attack: 'harm', autoChoose: false, minMana: 0 },
      {
        notice: (message, kind) => {
          notices.push(message);
          kinds.push(kind);
        }
      },
      (name) => (name === 'harm' ? harm : null),
      () => ({ combat: null, magery: null, crits: 0, family })
    );
    return { spells, notices, kinds };
  };

  it('opens with the attack verb on a monster one round finishes, and says why once', () => {
    const { spells, notices, kinds } = unit();
    expect(spells.opening(armed, kobold(5), 'in the room', 'a')).toBeNull();
    expect(spells.opening(armed, kobold(5), 'in the room', 'a')).toBeNull();
    expect(notesOf(notices, 'automation.spells.heldForMelee')).toHaveLength(1);
    expect(kinds).toEqual(['spell-held-melee']);
  });

  it('swaps the repeated spell for the attack verb once the monster is that low', () => {
    const { spells } = unit();
    spells.sent(cast('harm'));
    expect(spells.change(armed, kobold(5), 'a', 'a')?.command).toBe('a kobold');
  });

  it('casts at a monster the round leaves standing (the control)', () => {
    const { spells, notices } = unit();
    expect(spells.opening(armed, kobold(500), 'in the room', 'a')?.command).toBe('harm kobold');
    expect(notesOf(notices, 'automation.spells.heldForMelee')).toEqual([]);
  });

  it('casts where the health, the swing or the verb is unknown', () => {
    expect(unit().spells.opening(armed, kobold(null), 'in the room', 'a')?.command).toBe(
      'harm kobold'
    );
    expect(unit().spells.opening(base, kobold(5), 'in the room', 'a')?.command).toBe('harm kobold');
    expect(unit('majormud').spells.opening(base, kobold(5), 'in the room', 'a')?.command).toBe(
      'harm kobold'
    );
    expect(unit().spells.opening(armed, kobold(5), 'in the room', '')?.command).toBe('harm kobold');
  });
});

/*
 * Todo 54, the second half, removed 2026-11-25: a swing is never better than the
 * best spell, so a better monster in the room holds no cast.
 */
describe('a spell is not held back for a monster worth more of the mana', () => {
  const harm: WorldSpell = { id: 12, name: 'harm', level: 1, targets: 8, power: [5, 10] };
  const mob = (name: string, experience: number, hp: number): RoomOccupant => ({
    name,
    kind: 'mob',
    disposition: 'hostile',
    uncertain: false,
    costly: 'never',
    charmed: false,
    petrified: false,
    hidden: false,
    free: false,
    mob: {
      name,
      rawName: name,
      source: 'hybrid',
      charmed: false,
      disposition: 'hostile',
      uncertain: false,
      costly: 'never',
      experience,
      hp
    }
  });
  const rat = mob('rat', 5, 40);
  const at = (mana: number, ...others: RoomOccupant[]): CharacterState => ({
    ...EMPTY_CHARACTER,
    progress: { ...EMPTY_CHARACTER.progress, level: 5 },
    spellbook: [{ name: 'harm', short: 'harm', level: 1, cost: 2 }],
    vitals: { ...EMPTY_CHARACTER.vitals, mana, manaMax: 100, manaType: 'MA' },
    room: { ...EMPTY_CHARACTER.room, occupants: [rat, ...others] }
  });
  const target = { name: 'rat', entity: rat.mob ?? null, remaining: 40 };
  const unit = () => {
    const notices: string[] = [];
    const spells = new AttackSpells(
      { ...DEFAULT_CONFIG.automation.spells, attack: 'harm', autoChoose: false, minMana: 0 },
      { notice: (message) => notices.push(message) },
      (name) => (name === 'harm' ? harm : null),
      () => ({ combat: null, magery: null, crits: 0, family: 'greatermud' })
    );
    return { spells, notices };
  };

  it('casts at the rat even where the pool pays for one kill and the orc is worth more', () => {
    const { spells, notices } = unit();
    expect(spells.opening(at(20, mob('orc', 500, 40)), target, 'in the room', 'a')?.command).toBe(
      'harm rat'
    );
    expect(notices).toEqual([]);
  });

  it('casts where no swing lands, or the mana is unknown', () => {
    expect(
      unit().spells.opening(at(20, mob('orc', 500, 40)), target, 'in the room', '')?.command
    ).toBe('harm rat');
    const known = at(20, mob('orc', 500, 40));
    const blind = { ...known, vitals: { ...known.vitals, mana: null } };
    expect(unit().spells.opening(blind, target, 'in the room', 'a')?.command).toBe('harm rat');
  });
});

/*
 * Cretin at ten vampire bats (OCI, 2026-12-15): spirit horde opens, and once
 * the bats are hurt enough that one mana storm finishes them at
 * `killConfidence`, the cheaper storm takes the round. Rows 287 and 281 of
 * the Paradigm database at level 29 print 113–316 and 72–205; M.R. 58 lands
 * 96% of that on a 210-HP bat.
 */
describe('a cheaper room spell that finishes the fight', () => {
  const realm: Record<string, WorldSpell> = {
    'spirit horde': {
      id: 287,
      name: 'spirit horde',
      level: 28,
      mana: 60,
      energy: 1000,
      targets: 12,
      abilities: [[17, 0]],
      power: [55, 55],
      cap: 45,
      minGrowth: [1, 2],
      maxGrowth: [1, 9]
    },
    'mana storm': {
      id: 281,
      name: 'mana storm',
      level: 23,
      mana: 50,
      energy: 1000,
      targets: 12,
      abilities: [[17, 0]],
      power: [14, 60],
      cap: 33,
      minGrowth: [1, 2],
      maxGrowth: [1, 5]
    }
  };
  const bat = (name: string): RoomOccupant => ({
    name,
    kind: 'mob',
    disposition: 'hostile',
    uncertain: false,
    costly: 'never',
    charmed: false,
    petrified: false,
    hidden: false,
    free: false,
    mob: {
      name,
      rawName: name,
      source: 'hybrid',
      charmed: false,
      disposition: 'hostile',
      uncertain: false,
      costly: 'never',
      magicResist: 58,
      hp: 210
    }
  });
  const NAMES = ['large vampire bat', 'fat vampire bat', 'small vampire bat'];
  /** The bats, each name's estimate after a spirit horde printed `shown`, or fresh. */
  const bats = (shown: number | null): CharacterState => {
    const left = shown === null ? 210 : 210 - Math.trunc(shown * 0.96);
    return {
      ...EMPTY_CHARACTER,
      vitals: { ...EMPTY_CHARACTER.vitals, mana: 200, manaMax: 293 },
      progress: { ...EMPTY_CHARACTER.progress, level: 29 },
      spellbook: [
        { name: 'spirit horde', short: 'spir', level: 28, cost: 60 },
        { name: 'mana storm', short: 'msto', level: 23, cost: 50 }
      ],
      room: { ...EMPTY_CHARACTER.room, occupants: NAMES.map(bat) },
      combat: {
        ...EMPTY_CHARACTER.combat,
        attackers: NAMES,
        healthHere:
          shown === null
            ? {}
            : Object.fromEntries(
                NAMES.map((name) => [
                  name,
                  {
                    name,
                    max: 210,
                    source: 'realm' as const,
                    span: null,
                    damage: { mine: 210 - left, others: 0 },
                    remaining: left / 210,
                    observed: null,
                    sinceLook: null
                  }
                ])
              )
      }
    };
  };
  const target = (s: CharacterState) => ({
    name: 'large vampire bat',
    entity: s.room.occupants[0]!.mob ?? null,
    remaining: 210
  });
  function unit(autoChoose: boolean): { spells: AttackSpells; notices: string[] } {
    const notices: string[] = [];
    const spells = new AttackSpells(
      {
        ...DEFAULT_CONFIG.automation.spells,
        autoChoose,
        areaAttack: 'spirit horde',
        areaMinMobs: 3,
        areaMinMana: 0,
        minMana: 0,
        killConfidence: 0.9
      },
      { notice: (message) => notices.push(message) },
      (name) => realm[name] ?? null,
      () => ({ combat: null, magery: null, crits: 0, family: null })
    );
    return { spells, notices };
  }
  const roundOf = (spells: AttackSpells, s: CharacterState) =>
    spells.change(s, target(s), 'a', 'a')?.command;

  it('opens on spirit horde at fresh bats, which no mana storm can finish', () => {
    const { spells, notices } = unit(true);
    expect(roundOf(spells, bats(null))).toBe('spir');
    expect(notesOf(notices, 'automation.spells.roomFinish')).toEqual([]);
  });

  it('casts mana storm once a spirit horde of 150 has left 66 on each bat, and says so', () => {
    const { spells, notices } = unit(true);
    expect(roundOf(spells, bats(150))).toBe('msto');
    expect(notices).toContain(
      t('automation.spells.roomFinish', {
        spell: 'mana storm',
        first: 'spirit horde',
        chance: 100,
        cost: 50,
        firstCost: 60
      })
    );
  });

  it('keeps spirit horde where a mana storm finishes the bats only three times in four', () => {
    // A horde of 115 leaves 100: a storm lands 69–196, and 97 of its 128 rolls reach 100.
    const { spells } = unit(true);
    expect(roundOf(spells, bats(115))).toBe('spir');
  });

  it('keeps to the typed spell with Auto Choose Best Spell off', () => {
    const { spells } = unit(false);
    expect(roundOf(spells, bats(150))).toBe('spir');
  });
});

/*
 * Todo 55: with Auto Choose Best Spell on, the book's room spells follow
 * `areaAttack` by damage per mana, and the next takes over when the first
 * cannot be paid for.
 */
describe('the next room spell in the book', () => {
  const fireball: WorldSpell = {
    id: 1,
    name: 'fireball',
    level: 15,
    mana: 34,
    energy: 1000,
    targets: 12,
    abilities: [[17, 0]],
    power: [26, 40]
  };
  const swarm: WorldSpell = {
    id: 2,
    name: 'swarm',
    level: 12,
    mana: 28,
    energy: 1000,
    targets: 12,
    abilities: [[17, 0]],
    power: [17, 28]
  };
  const realm: Record<string, WorldSpell> = { fireball, swarm };

  function crowded(mana: number): CharacterState {
    return {
      ...EMPTY_CHARACTER,
      vitals: { ...EMPTY_CHARACTER.vitals, mana, manaMax: 100 },
      progress: { ...EMPTY_CHARACTER.progress, level: 30 },
      spellbook: [
        { name: 'fireball', short: 'fbal', level: 15, cost: 34 },
        { name: 'swarm', short: 'swar', level: 12, cost: 28 }
      ],
      combat: { ...EMPTY_CHARACTER.combat, attackers: ['orc', 'orc', 'orc'] }
    };
  }

  function unit(autoChoose: boolean): { spells: AttackSpells; notices: string[] } {
    const notices: string[] = [];
    const spells = new AttackSpells(
      {
        ...DEFAULT_CONFIG.automation.spells,
        autoChoose,
        areaAttack: 'fireball',
        areaMinMobs: 2,
        areaMinMana: 0,
        minMana: 0
      },
      { notice: (message) => notices.push(message) },
      (name) => realm[name] ?? null,
      () => ({ combat: null, magery: null, crits: 0, family: null })
    );
    return { spells, notices };
  }

  const target = { name: 'orc', entity: null, remaining: null };

  it('casts the typed room spell while the pool pays for it (the control)', () => {
    const { spells } = unit(true);
    const change = spells.change(crowded(60), target, 'a', 'a');
    expect(change?.command).toBe('fbal');
    expect(change?.decision).toBe('room-spell');
  });

  it('casts swarm when fireball cannot be paid for, and says so', () => {
    const { spells, notices } = unit(true);
    expect(spells.change(crowded(30), target, 'a', 'a')?.command).toBe('swar');
    expect(notices).toContain(
      t('automation.spells.roomTakeover', { first: 'fireball', spell: 'swarm' })
    );
  });

  it('keeps to the typed spell with Auto Choose Best Spell off', () => {
    const { spells } = unit(false);
    expect(spells.change(crowded(30), target, 'a', 'a')).toBe(null);
  });

  /*
   * Corrosion lowers the room's M.R. by 10 for 58 rounds at level 30; three
   * M.R. 80 monsters of 1,000 hit points hold out long enough for it to pay
   * (`roomspells.test.ts` has the arithmetic).
   */
  describe('with a debuff in the book', () => {
    const corrosion: WorldSpell = {
      id: 5,
      name: 'corrosion',
      level: 24,
      mana: 15,
      targets: 12,
      duration: 1,
      durationGrowth: [1, 4],
      cap: 40,
      abilities: [
        [2, 0],
        [36, -10],
        [7, -50]
      ],
      power: [-8, -8]
    };
    const withCorrosion: Record<string, WorldSpell> = { ...realm, corrosion };
    const resists = (name: string): RoomOccupant => ({
      name,
      kind: 'mob',
      disposition: 'hostile',
      uncertain: false,
      costly: 'never',
      charmed: false,
      petrified: false,
      hidden: false,
      free: false,
      mob: {
        name,
        rawName: name,
        source: 'hybrid',
        charmed: false,
        disposition: 'hostile',
        uncertain: false,
        costly: 'never',
        magicResist: 80,
        hp: 1000
      }
    });
    const tough = (magicResist: number | null): CharacterState => {
      const base = crowded(100);
      return {
        ...base,
        spellbook: [
          ...(base.spellbook ?? []),
          { name: 'corrosion', short: 'corr', level: 24, cost: 15 }
        ],
        room: {
          ...base.room,
          occupants: [resists('orc'), resists('goblin'), resists('kobold')].map((who) =>
            magicResist === null ? { ...who, mob: { ...who.mob!, magicResist: undefined } } : who
          )
        },
        combat: { ...base.combat, attackers: ['orc', 'goblin', 'kobold'] }
      };
    };
    const orc = (magicResist: number | null) => ({
      name: 'orc',
      entity: tough(magicResist).room.occupants[0]!.mob ?? null,
      remaining: 1000
    });
    const debuffing = (): { spells: AttackSpells; notices: string[] } => {
      const notices: string[] = [];
      const spells = new AttackSpells(
        {
          ...DEFAULT_CONFIG.automation.spells,
          autoChoose: true,
          areaAttack: 'fireball',
          areaMinMobs: 2,
          areaMinMana: 0,
          minMana: 0
        },
        { notice: (message) => notices.push(message) },
        (name) => withCorrosion[name] ?? null,
        () => ({ combat: null, magery: null, crits: 0, family: null })
      );
      return { spells, notices };
    };

    it('casts corrosion once, then the room spell on the next round', () => {
      const { spells, notices } = debuffing();
      const first = spells.change(tough(80), orc(80), 'a', 'a');
      expect(first?.command).toBe('corr');
      expect(first?.decision).toBe('room-debuff-first');
      expect(notesOf(notices, 'automation.spells.debuffFirst')).toHaveLength(1);
      spells.sent(first!.action);
      expect(spells.change(tough(80), orc(80), 'a', 'a')?.command).toBe('fbal');
      // A new fight may cast it again.
      spells.fightEnded();
      expect(spells.change(tough(80), orc(80), 'a', 'a')?.command).toBe('corr');
    });

    it('casts the room spell straight away where no resistance was read (the control)', () => {
      const { spells, notices } = debuffing();
      expect(spells.change(tough(null), orc(null), 'a', 'a')?.command).toBe('fbal');
      expect(notesOf(notices, 'automation.spells.debuffFirst')).toEqual([]);
    });
  });

  /*
   * `spells.areaPrecast`, MegaMUD's `PreMultAttack` (the user, 2026-11-30):
   * flash ahead of the room spell, cast until one cast is confirmed, and owed
   * again on the next arrival or once the room has no monster left. Flash's
   * row is the shipped realm's (`Targets` 12, AC -5, accuracy -8).
   */
  describe('with a precast set', () => {
    const flash: WorldSpell = {
      id: 51,
      name: 'flash',
      level: 7,
      mana: 10,
      targets: 12,
      abilities: [
        [2, -5],
        [22, -8]
      ]
    };
    const withFlash: Record<string, WorldSpell> = { ...realm, flash };
    const orcHere: RoomOccupant = {
      name: 'orc',
      kind: 'mob',
      disposition: 'hostile',
      uncertain: false,
      costly: 'never',
      charmed: false,
      petrified: false,
      hidden: false,
      free: false
    };
    const room = (arrival: number, monsters = 3): CharacterState => {
      const base = crowded(100);
      return {
        ...base,
        spellbook: [
          ...(base.spellbook ?? []),
          { name: 'flash', short: 'flas', level: 7, cost: 10 }
        ],
        room: {
          ...base.room,
          arrival,
          occupants: Array.from({ length: monsters }, () => orcHere)
        }
      };
    };
    const precasting = (areaPrecast = 'flash'): { spells: AttackSpells; notices: string[] } => {
      const notices: string[] = [];
      const spells = new AttackSpells(
        {
          ...DEFAULT_CONFIG.automation.spells,
          autoChoose: false,
          areaAttack: 'fireball',
          areaPrecast,
          areaMinMobs: 2,
          areaMinMana: 0,
          minMana: 0
        },
        { notice: (message) => notices.push(message) },
        (name) => withFlash[name] ?? null,
        () => ({ combat: null, magery: null, crits: 0, family: null })
      );
      return { spells, notices };
    };
    const confirmed = block('spell-cast', { caster: 'You', spell: 'flash' });
    const fizzled = block('spell-failed', { spell: 'flash' });
    /** Flash sent and confirmed on `arrival`. */
    const flashed = (spells: AttackSpells, arrival: number): void => {
      const first = spells.change(room(arrival), target, 'a', 'a');
      expect(first?.command).toBe('flas');
      spells.sent(first!.action);
      spells.heard(confirmed, room(arrival));
    };

    it('casts flash bare before the room spell, and says so once', () => {
      const { spells, notices } = precasting();
      const first = spells.change(room(1), target, 'a', 'a');
      expect(first?.command).toBe('flas');
      expect(first?.decision).toBe('room-precast');
      // Flash breaks the fight it is cast into (its `*Combat Off*`), and nothing confirmed it.
      spells.sent(first!.action);
      spells.fightEnded();
      spells.sent(spells.change(room(1), target, 'a', 'a')!.action);
      expect(notices).toEqual([
        t('automation.spells.precastFirst', { spell: 'flash', room: 'fireball' })
      ]);
    });

    it('puts the room spell right behind it, since it is off the round', () => {
      const { spells } = precasting();
      const first = spells.change(room(1), target, 'a', 'a');
      expect(first?.then?.command).toBe('fbal');
      expect(first?.then?.action).toEqual({
        kind: 'spell',
        spell: 'fireball',
        area: true,
        by: 'module'
      });
    });

    /* The fireball may wait in the queue behind flash (the player typing): it is owed from flash's send. */
    it('holds the room from the precast’s send, before the room spell leaves', () => {
      const { spells } = precasting();
      const first = spells.change(room(1), target, 'a', 'a');
      spells.sent(first!.action);
      spells.heard(confirmed, room(1));
      // The control: flash answered and the fireball not yet owed, nothing holds the room.
      expect(spells.holdsTheRoom(room(1))).toBe(false);
      spells.owedBehind(first!.then!.action);
      expect(spells.holdsTheRoom(room(1))).toBe(true);
    });

    it('opens a crowded room on the precast, the room spell behind it', () => {
      const { spells } = precasting();
      const fresh = spells.opening(room(1), target, '', 'a');
      expect(fresh?.command).toBe('flas');
      expect(fresh?.then?.command).toBe('fbal');
      // The control: one monster is too few for the room spell, so nothing is cast at the room.
      const lone = spells.opening(
        { ...room(1, 1), combat: { ...room(1).combat, attackers: ['orc'] } },
        target,
        '',
        'a'
      );
      expect(lone?.action).not.toMatchObject({ area: true });
      expect(lone?.then).toBeUndefined();
    });

    it('casts it again after a cast that failed', () => {
      const { spells } = precasting();
      const first = spells.change(room(1), target, 'a', 'a');
      spells.sent(first!.action);
      spells.heard(fizzled, room(1));
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('flas');
    });

    it('casts the room spell once a cast is confirmed, for the next fight in the room too', () => {
      const { spells } = precasting();
      flashed(spells, 1);
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('fbal');
      spells.fightEnded();
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('fbal');
    });

    it('owes it again on the next arrival', () => {
      const { spells } = precasting();
      flashed(spells, 1);
      expect(spells.change(room(2), target, 'a', 'a')?.command).toBe('flas');
    });

    it('owes it again once the room has had no monster left', () => {
      const { spells } = precasting();
      flashed(spells, 1);
      // The control: the same room with its monsters still standing owes nothing.
      spells.heard(block('room'), room(1));
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('fbal');
      spells.fightEnded();
      spells.heard(block('room'), room(1, 0));
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('flas');
    });

    it('takes a cast the player typed as the room’s', () => {
      const { spells } = precasting();
      spells.heard(confirmed, room(1));
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('fbal');
    });

    it('casts the room spell without it after six rounds with no cast confirmed, and says so', () => {
      const { spells, notices } = precasting();
      for (let round = 0; round < 6; round += 1) {
        const precast = spells.change(room(1), target, 'a', 'a');
        expect(precast?.command).toBe('flas');
        spells.sent(precast!.action);
        spells.fightEnded();
      }
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('fbal');
      expect(notesOf(notices, 'automation.spells.precastGaveUp')).toHaveLength(1);
      expect(spells.change(room(1), target, 'a', 'a')?.command).toBe('fbal');
      // The next room is owed it again.
      expect(spells.change(room(2), target, 'a', 'a')?.command).toBe('flas');
    });

    /* `spellOpens` asks `opening` only to know whether a spell opens, every state, for every monster. */
    it('counts a round only when the precast is sent, so asking alone gives nothing up', () => {
      const { spells, notices } = precasting();
      for (let ask = 0; ask < 10; ask += 1) spells.opening(room(1), target, '', 'a');
      const opened = spells.opening(room(1), target, '', 'a');
      expect(opened?.command).toBe('flas');
      expect(opened?.then?.command).toBe('fbal');
      expect(notesOf(notices, 'automation.spells.precastGaveUp')).toHaveLength(0);
      expect(notesOf(notices, 'automation.spells.precastFirst')).toHaveLength(0);
      // The control: the send is what is counted and said.
      spells.sent(opened!.action);
      expect(notesOf(notices, 'automation.spells.precastFirst')).toHaveLength(1);
    });

    it('casts no precast while the fight is too small for the room spell', () => {
      const { spells } = precasting();
      const lone = { ...room(1, 1), combat: { ...room(1).combat, attackers: ['orc'] } };
      expect(spells.change(lone, target, 'a', 'a')?.command).not.toBe('flas');
    });
  });
});

/*
 * Todo 857: soul rip's caster sees `You begin to chant in a fierce tone!`
 * (message 3086, role 1) and then `A strange force rips into big mangy dog
 * for 137 damage!` (message 3087, spells 211|5033), neither naming the spell
 * nor the caster (orohost wire, `todo/archive/…857-soul-rip-caster-orohost.txt`).
 */
describe('casts per target for a spell whose landing names no caster', () => {
  const SOUL_RIP = { id: 211, name: 'soul rip' } as WorldSpell;
  const dog = { name: 'big mangy dog', entity: null, remaining: null };
  const start = (role: string) =>
    block('realm-message', {
      message: '3086',
      role,
      ...(role === '1' ? {} : { fills: 'Fatyoshi' })
    });
  const landing = block('user-hits', {
    line: 'A strange force rips into big mangy dog',
    target: 'big mangy dog',
    damage: '137',
    message: '3087',
    spells: '211|5033'
  });

  function caster(attackCasts: number): { spells: AttackSpells; notices: string[] } {
    const notices: string[] = [];
    const spells = new AttackSpells(
      {
        ...DEFAULT_CONFIG.automation.spells,
        attack: 'soul rip',
        autoChoose: false,
        minMana: 0,
        attackCasts
      },
      {
        notice: (message) => notices.push(message),
        castStartOf: (spell) => (spell === 'soul rip' ? 3086 : null)
      },
      (name) => (name === 'soul rip' ? SOUL_RIP : null),
      () => ({ combat: null, magery: null, crits: 0, family: null })
    );
    spells.onTarget(dog.name);
    spells.sent(cast('soul rip'));
    spells.heard(block('combat-status', { status: 'Engaged' }), EMPTY_CHARACTER);
    return { spells, notices };
  }

  it('stops at the cap after its own start line and one landing, and says why once', () => {
    const { spells, notices } = caster(1);
    spells.heard(start('1'), EMPTY_CHARACTER);
    spells.heard(landing, EMPTY_CHARACTER);
    expect(spells.change(EMPTY_CHARACTER, dog, 'a', 'a')?.command).toBe('a big mangy dog');
    expect(notesOf(notices, 'automation.combat.spellCountedUnnamed')).toHaveLength(1);
  });

  it('counts nothing after another caster’s start line (the control)', () => {
    const { spells } = caster(1);
    spells.heard(start('1'), EMPTY_CHARACTER);
    spells.heard(start('3'), EMPTY_CHARACTER);
    spells.heard(landing, EMPTY_CHARACTER);
    expect(spells.change(EMPTY_CHARACTER, dog, 'a', 'a')).toBeNull();
  });

  it('casts on with no cap however many land', () => {
    const { spells } = caster(0);
    spells.heard(start('1'), EMPTY_CHARACTER);
    spells.heard(landing, EMPTY_CHARACTER);
    spells.heard(landing, EMPTY_CHARACTER);
    expect(spells.change(EMPTY_CHARACTER, dog, 'a', 'a')).toBeNull();
  });
});

/*
 * Issue 37: Alanon, a druid set to earthquake at three monsters, one a fight,
 * then elemental fury. The caster sees `You make a sharp gesture!` (message
 * 586, role 1) and one `An earthquake rocks the room for 175 damage!` a cast
 * (message 585, spells 295|5011). No cast was counted, so the cap never held
 * and the server repeated earthquake until every giant crab was dead.
 */
describe('AE casts per fight for a room spell', () => {
  const EARTHQUAKE = { id: 295, name: 'earthquake' } as WorldSpell;
  const crab = { name: 'giant crab', entity: null, remaining: null };
  const crabs: CharacterState = {
    ...EMPTY_CHARACTER,
    combat: {
      ...EMPTY_CHARACTER.combat,
      attackers: ['giant crab', 'giant crab', 'giant crab']
    }
  };
  const gesture = block('realm-message', { message: '586', role: '1', kind: 'spell' });
  const quake = block('user-hits', {
    line: 'An earthquake rocks the room',
    damage: '175',
    target: 'earthquake rocks the room',
    message: '585',
    role: '1',
    spells: '295|5011'
  });

  function druid(areaCasts: number): AttackSpells {
    const spells = new AttackSpells(
      {
        ...DEFAULT_CONFIG.automation.spells,
        attack: 'elemental fury',
        attackCasts: 99,
        areaAttack: 'earthquake',
        areaMinMobs: 3,
        areaCasts,
        areaMinMana: 0,
        autoChoose: false,
        minMana: 0
      },
      { castStartOf: (spell) => (spell === 'earthquake' ? 586 : null) },
      (name) => (name === 'earthquake' ? EARTHQUAKE : null),
      () => ({ combat: null, magery: null, crits: 0, family: null })
    );
    spells.onTarget(crab.name);
    spells.sent({ kind: 'spell', spell: 'earthquake', area: true, by: 'module' });
    spells.heard(block('combat-status', { status: 'Engaged' }), crabs);
    return spells;
  }

  it('keeps earthquake repeating until one lands (the control)', () => {
    const spells = druid(1);
    spells.heard(gesture, crabs);
    expect(spells.change(crabs, crab, 'a', 'a')).toBeNull();
  });

  it('casts elemental fury once one earthquake has landed', () => {
    const spells = druid(1);
    spells.heard(gesture, crabs);
    spells.heard(quake, crabs);
    expect(spells.change(crabs, crab, 'a', 'a')?.command).toBe('elemental fury giant crab');
  });

  it('casts no second earthquake after a kill with four crabs left, until the room is clear', () => {
    const four: CharacterState = {
      ...crabs,
      combat: { ...crabs.combat, attackers: [...crabs.combat.attackers, 'giant crab'] }
    };
    const spells = druid(1);
    spells.heard(gesture, four);
    spells.heard(quake, four);
    // The first crab's `*Combat Off*`.
    spells.fightEnded();
    expect(spells.change(four, crab, 'a', 'a')?.command).toBe('elemental fury giant crab');
    spells.roomSeen(four, EMPTY_CHARACTER);
    expect(spells.change(four, crab, 'a', 'a')?.command).toBe('earthquake');
  });

  it('keeps earthquake repeating with no cap', () => {
    const spells = druid(0);
    spells.heard(gesture, crabs);
    spells.heard(quake, crabs);
    spells.heard(quake, crabs);
    expect(spells.change(crabs, crab, 'a', 'a')).toBeNull();
  });
});

/*
 * The round spell is a chain (`attackChain`): the first of attack, fallback
 * and third that is not capped, under its mana floor or unpayable is cast.
 */
describe('the attack spell chain', () => {
  const kobold = { name: 'tall kobold thief', entity: null, remaining: null };
  const book = [
    { name: 'lightning bolt', short: 'lbol', level: 1, cost: 5 },
    { name: 'magic missile', short: 'mmis', level: 1, cost: 1 },
    { name: 'frost bolt', short: 'fbol', level: 1, cost: 1 }
  ];
  const withMana = (mana: number): CharacterState => ({
    ...EMPTY_CHARACTER,
    spellbook: book,
    vitals: { ...EMPTY_CHARACTER.vitals, mana, manaMax: 100, manaType: 'MA' }
  });
  const chain = (over: Partial<typeof DEFAULT_CONFIG.automation.spells>): AttackSpells =>
    new AttackSpells(
      {
        ...DEFAULT_CONFIG.automation.spells,
        attack: 'lbol',
        attackFallback: 'mmis',
        autoChoose: false,
        minMana: 0,
        ...over
      },
      {},
      () => null,
      () => ({ combat: null, magery: null, crits: 0, family: null })
    );
  const blow = (spell: string) =>
    block('user-hits', {
      attacker: 'You',
      line: `cast ${spell} at tall kobold thief`,
      damage: '15'
    });

  it('casts the first spell once, then the fallback (lbol, then mmis)', () => {
    const spells = chain({ attackCasts: 1 });
    const state = withMana(90);
    const opening = spells.opening(state, kobold, 'in the room', 'a');
    expect(opening?.command).toBe('lbol tall kobold thief');
    spells.sent(opening!.action);
    spells.heard(block('combat-status', { status: 'Engaged' }), state);
    spells.heard(blow('lightning bolt'), state);
    expect(spells.change(state, kobold, 'a', 'a')?.command).toBe('mmis tall kobold thief');
  });

  it('casts the first spell only above its mana floor (the control keeps it above)', () => {
    expect(
      chain({ attackMinMana: 0.6 }).opening(withMana(60), kobold, 'in the room', 'a')?.command
    ).toBe('lbol tall kobold thief');
    expect(
      chain({ attackMinMana: 0.6 }).opening(withMana(59), kobold, 'in the room', 'a')?.command
    ).toBe('mmis tall kobold thief');
  });

  it('leaves a spell under its floor to the next and to the third one in turn', () => {
    const over = { attackMinMana: 0.6, fallbackMinMana: 0.3, attackThird: 'fbol' };
    expect(chain(over).opening(withMana(40), kobold, 'in the room', 'a')?.command).toBe(
      'mmis tall kobold thief'
    );
    expect(chain(over).opening(withMana(20), kobold, 'in the room', 'a')?.command).toBe(
      'fbol tall kobold thief'
    );
  });

  it('goes on to the next spell where the first cannot be paid for', () => {
    expect(chain({}).opening(withMana(3), kobold, 'in the room', 'a')?.command).toBe(
      'mmis tall kobold thief'
    );
  });

  it('casts the fallback never first with no attack spell', () => {
    expect(chain({ attack: '' }).opening(withMana(90), kobold, 'in the room', 'a')).toBeNull();
  });
});

/*
 * Yang, 2027-01-02: Auto Choose Best Spell on and `attackMinMana` 0.9, and
 * godstrike went out down to 20 of 221 mana, leaving nothing to heal with.
 */
describe('the spell Auto Choose Best Spell picks', () => {
  const realm: Record<string, WorldSpell> = {
    'fire jet': {
      id: 9,
      name: 'fire jet',
      level: 6,
      mana: 5,
      targets: 8,
      power: [30, 55],
      abilities: [[17, 0]],
      element: 'fire'
    }
  };
  const caster = (attackMinMana: number, attackFallback = ''): AttackSpells =>
    new AttackSpells(
      {
        ...DEFAULT_CONFIG.automation.spells,
        autoChoose: true,
        minMana: 0,
        attackMinMana,
        attack: attackFallback === '' ? '' : 'godstrike',
        attackFallback
      },
      { notice: () => undefined },
      (name) => realm[name] ?? null,
      () => ({ combat: null, magery: null, crits: 0, family: null })
    );
  const fight: CharacterState = {
    ...EMPTY_CHARACTER,
    inCombat: true,
    vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' },
    progress: { ...EMPTY_CHARACTER.progress, level: 10 },
    spellbook: [{ name: 'fire jet', short: 'fjet', level: 6, cost: 5 }],
    combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'mutant' }
  };
  const mutant = { name: 'mutant', entity: null, remaining: 100 };

  it('is held below the attack floor, as the typed attack spell is', () => {
    expect(caster(0).change(fight, mutant, 'a', 'a')?.command).toBe('fjet mutant');
    expect(caster(0.5).change(fight, mutant, 'a', 'a')).toBeNull();
    // Below it the typed fallback takes over; the chain needs a typed attack first.
    expect(caster(0.5, 'fire jet').change(fight, mutant, 'a', 'a')?.command).toBe('fjet mutant');
  });
});
