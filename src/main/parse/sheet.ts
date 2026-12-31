/**
 * What the character *is*: its vitals, its progression and its afflictions —
 * the status line, the stat sheet, experience and lives, the spellbook and
 * the conditions.
 *
 * The sheet cluster out of `CharacterTracker` (`mudengine-wire` › *Five
 * clusters live outside the tracker*), todo 721: each case in `reduce` keeps
 * its line and calls one function here. What needs no memory is `state in →
 * state out`; `StatusLine` owns the matcher `pro` built. What the buffs have
 * taught is its helper's, `effects.ts` (`EffectTracker`).
 */
import {
  AFFLICTIONS_ENDED,
  NO_COMBAT,
  poolNamed,
  listedSum,
  promptExpBehind,
  wornNames,
  type AbilitySums,
  type Affliction,
  type Afflictions,
  type CharacterState,
  type StatusLineFacts,
  type KnownSpell
} from '../../shared/character';
import {
  derivedExperienceTable,
  experienceSeed,
  neededAt,
  withDerivedExperience,
  withRealmExperience,
  type ExperienceLevel,
  type ExperienceTable
} from '../../shared/experience';
import {
  expCorrected,
  readingOf,
  statlineMatcher,
  type StatlineReading
} from '../../shared/statline';
import type { BelongingsSink } from '../../shared/belongings';
import { spellEffectSum } from '../../shared/castUntil';
import { listsSpell, taughtBy, withSpell } from '../../shared/learning';
import { bareName } from '../../shared/items';
import { lockLoadout } from '../../shared/gearLocks';
import { withCorpse } from '../../shared/corpses';
import { withDeath } from '../../shared/deathPile';
import { diesWithoutCorpse, type RealmFamily } from '../../shared/realm';
import { restingSaysUnpoisoned } from '../../shared/abilities';
import { carried } from './record';
import { keepSheet, readStatAll, statedBasis } from '../../shared/stated';
import type { Block } from '../../shared/blocks';
import { unmoved } from '../../shared/keptByParts';
import { figure } from '../../shared/values';
import type { WorldSpell } from '../../shared/world';
import type { WorldGraph } from '../world/WorldGraph';
import { withoutItem, withoutReadied } from './inventory';
import { STATUS_LINE, WOUNDED_REFUSAL } from './patterns';

type Groups = Block['groups'];
type Rows = ReadonlyArray<Record<string, string>>;

/** The realm as a read scroll reads it: the spell's row, and which carried item teaches it. */
export type ScrollWorld = Pick<WorldGraph, 'spellNamed' | 'itemsNamed'>;
/** The realm as the experience table reads it: what a race and class pay per level. */
export type ExperienceWorld = Pick<WorldGraph, 'experiencePercent'>;

/**
 * The prompt's optional fields, read for what the client recognises.
 *
 * `Need=`, `Exp=` and `Wealth=` are switched on by the player and appear in
 * whichever order and with whichever separator they chose; `: Need n XP` is
 * one realm's spelling of the first. Anything else is skipped, not refused.
 */
function statusFields(fields: string | undefined): {
  need?: number;
  exp?: number;
  wealth?: number;
} {
  if (!fields) return {};
  const out: { need?: number; exp?: number; wealth?: number } = {};
  // Signed: once the next level is affordable the realm prints it below zero.
  const need = /(?:Need=|: ?Need )(-?\d+)/i.exec(fields);
  const exp = /\bExp=(\d+)/i.exec(fields);
  const wealth = /\b(?:Wealth|CASH)=(\d+)/i.exec(fields);
  if (need?.[1]) out.need = Number(need[1]);
  if (exp?.[1]) out.exp = Number(exp[1]);
  if (wealth?.[1]) out.wealth = Number(wealth[1]);
  return out;
}

/**
 * The last section `abil` prints, and therefore the proof it was all read.
 *
 * `Player.GetAllAbilitiesFormattedString` appends the five containers in a
 * fixed order and appends each heading whether or not the container holds
 * anything, so this word arriving is the listing saying it finished. It
 * matters because the quest counters live in that very section, and because
 * *absence* is only readable as zero in a listing that ran to its end.
 */
const LAST_ABILITY_SECTION = 'GrantedAbilities';
/** The same section as OmniverseBBS writes it, which tells a MajorMUD board's list (`AbilitySums.stock`). */
const STOCK_LAST_ABILITY_SECTION = 'Granted Abilities';
/** The section a spell on the character is listed under, lower case, kept beside the sums (`AbilitySums.spells`). */
const SPELL_ABILITY_SECTION = 'spell effects';

/**
 * The `abil` listing, read into one sum per ability id.
 *
 * Summed across the sections rather than kept per source, because the sum is
 * what the realm's own gates test — `checkability`, `checkabilityexact` and
 * `testability` each read `Player.GetAbility(id).Sum`, which adds the granted,
 * worn, spell, race and class containers together. `AC(2)` is printed twice by
 * a character wearing armour (50 from the race, 510 from the kit) and the
 * server's answer is 560.
 *
 * **A listing that stopped early is kept, not thrown away.** The rows that
 * arrived are rows the server printed and nothing about them is in doubt; what
 * a short listing cannot support is the *enumeration* — reading an id it never
 * named as zero — so `complete` carries that one judgement to the reader and
 * the reader falls back to what it had for the ids the listing is silent
 * about. Refusing the whole block was the first cut and it was wrong twice
 * over: it threw away counters the server had just stated, and it did so
 * without saying anything at all, which is a decision nobody can read.
 */
function readAbilityListing(rows: Rows): {
  sums: Record<number, number>;
  spells: Record<number, number>;
  complete: boolean;
  stock: boolean;
} {
  const sums: Record<number, number> = {};
  const spells: Record<number, number> = {};
  let complete = false;
  let stock = false;
  let section: string | null = null;
  for (const row of rows) {
    const source = row['source'];
    if (source !== undefined) {
      section = source.toLowerCase();
      if (source === STOCK_LAST_ABILITY_SECTION) stock = true;
      if (source === LAST_ABILITY_SECTION || stock) complete = true;
      continue;
    }
    const id = figure(row['id']);
    const value = figure(row['value']);
    if (id === null || value === null) continue;
    sums[id] = (sums[id] ?? 0) + value;
    if (section === SPELL_ABILITY_SECTION) spells[id] = (spells[id] ?? 0) + value;
  }
  return { sums, spells, complete, stock };
}

/** One affliction flag moved, or null when the server said what was already known. */
export function afflicted(
  s: CharacterState,
  which: keyof Afflictions,
  value: Affliction
): CharacterState | null {
  if (s.afflictions[which] === value) return null;
  return { ...s, afflictions: { ...s.afflictions, [which]: value } };
}

/** `user-health`: the cheap way to learn a maximum. */
export function healthStated(s: CharacterState, g: Groups): CharacterState | null {
  /*
   * `health` reports current *and* maximum on one line.
   *
   * The status line carries no maximum and the stat sheet costs a whole
   * screen, so this is the cheap way to learn one — and the only one a
   * rule can afford to run often. Both numbers are taken: they arrive
   * together and are therefore consistent with each other, which two
   * separate readings would not be.
   */
  const hp = figure(g['hp']);
  const hpMax = figure(g['hpMax']);
  if (hp === null && hpMax === null) return null;
  return {
    ...s,
    vitals: { ...s.vitals, hp: hp ?? s.vitals.hp, hpMax: hpMax ?? s.vitals.hpMax }
  };
}

/** `user-rests`: resting, meditating or `awake` (neither), as the sentence said. */
/**
 * `user-rests`. A rest that begins on a realm that refuses every poisoned
 * `rest` ends a poison whose wear-off line was not read, which would stop
 * every later rest (`PoisonDoubt` tries the one that asks).
 */
export function rested(
  s: CharacterState,
  state: string | undefined,
  family: RealmFamily | null
): CharacterState {
  const cured = state === 'resting' && restingSaysUnpoisoned(family);
  return {
    ...(cured ? (afflicted(s, 'poisoned', 'no') ?? s) : s),
    vitals: {
      ...s.vitals,
      resting: state === 'resting',
      meditating: state === 'meditating'
    }
  };
}

/** `user-mortally-wounded`: on the ground. The same state when it already was. */
export function droppedWounded(s: CharacterState): CharacterState {
  return s.mortallyWounded ? s : { ...s, mortallyWounded: true };
}

/**
 * `command-refused`: on the ground where the refusal says so, else null. A
 * trap prints no `drops to the ground`: a stone wheel took Rayzor from 111 to
 * -61 and `rest`, `search` and a heal went on for five minutes, 24 commands
 * each answered with this sentence (OmniverseBBS, 2026-12-29 01:29:38).
 */
export function refusedWounded(s: CharacterState, text: string): CharacterState | null {
  return !s.mortallyWounded && WOUNDED_REFUSAL.test(text) ? { ...s, mortallyWounded: true } : null;
}

/**
 * Whether a prompt's health leaves the character on the ground: up at 1 or
 * more, down when it falls under 1 from above or is first read there. A
 * prompt still under 1 keeps what was known, so the one between `You have
 * been killed!` and the temple (Rayzor's, at -105) is not a second fall.
 */
function groundedBy(s: CharacterState, hp: number | null): boolean {
  if (hp === null) return s.mortallyWounded;
  if (hp >= 1) return false;
  const was = s.vitals.hp;
  return s.mortallyWounded || was === null || was >= 1;
}

/**
 * `user-dies`: the state the death leaves. What it forgets — the queue, the
 * fight, the trail — is the tracker's.
 *
 * The room keeps its name and number, since clearing them would blank the
 * map until the temple's block two lines away replaces the room. Its
 * occupants go: the realm moves the dead character out of their reach, and
 * kept until that block, the monster that killed it read as standing beside
 * a naked character in the temple (2026-10-19, Soul hung up there).
 */
export function died(s: CharacterState, at: number, family: RealmFamily | null): CharacterState {
  // Death strips what was cast: the temple room two lines away holds a
  // character with none of its blessings, and a list kept through it
  // would stop every recast until each fallback clock ran out.
  return {
    ...s,
    inCombat: false,
    combat: NO_COMBAT,
    room: { ...s.room, occupants: [] },
    buffs: [],
    // And every condition a spell put on it: a knockdown kept through the
    // death read the character in the temple as held, and no route or lap
    // moved it again (2026-10-07, Soul for 15 minutes after `You are flat on
    // your back!`). `stoodUp` only releases on a landed step, and the server
    // ends every spell effect at the death (`RemoveSpellAbilities`).
    afflictions: AFFLICTIONS_ENDED,
    // The death ends the state the drop began: a character in the temple
    // is standing, and the status line two lines away will say so anyway.
    // Cleared here so nothing is held between the two (todo 20).
    mortallyWounded: false,
    /*
     * The pack goes with the death: `Player.Killed` drops every item that is
     * neither loyal nor major-cursed and the purse goes to the corpse
     * (`DropAllItems`, `playerCorpse.Money`). So the purse is none from here,
     * never the figure carried into the fight: a route priced on it walked a
     * dead character to a toll gate it could not pay (2026-10-02). The `i`
     * asked after (`STALE_AFTER`, while routines are on) puts back anything
     * loyal.
     */
    inventory: {
      ...s.inventory,
      items: [],
      keys: [],
      wealth: 0,
      coins: { runic: 0, platinum: 0, gold: 0, silver: 0, copper: 0 }
    },
    /*
     * And what the gear gave went with it (the armour class, the damage
     * resist, and the magic resistance items add, `Player.MRes`), so the three
     * are unknown until the `st` asked after says them (`STALE_AFTER`). Kept, they
     * read a stripped character as dressed: `GearRecovery` waits on an armour
     * class of 0 and decided, on the old figure, that nothing was lost
     * (2026-10-06, Vaelor's gear left in Slum Street without a word).
     */
    progress: { ...s.progress, armourClass: null, damageResist: null, magicRes: null },
    // The saved gear held to what it died in until each item comes back (todo 82).
    loadout: lockLoadout(s.loadout, at),
    // Where it died, kept for the kit lying there (`GearRecovery`): the
    // room the character was standing in when the sentence arrived.
    lastDeath: {
      map: s.room.map,
      number: s.room.number,
      name: s.room.name,
      at
    },
    // And the corpse lying there, for the Map card's gravestone, with what it
    // held, so taking one of those in its room takes the gravestone off.
    corpses: withCorpse(
      s.corpses,
      s.room,
      s.inventory.listedAt === null ? null : carried(s.inventory).names,
      at
    ),
    // And what it carried, by name and count, to cross off as each comes back:
    // only where the death leaves it on the floor and no corpse holds it.
    deathPiles: diesWithoutCorpse(family)
      ? withDeath(s.deathPiles, s.room, carried(s.inventory), at)
      : s.deathPiles
  };
}

/** `user-lives`: the absolute the server restated, or null when it did not move. */
export function livesStated(s: CharacterState, said: string | undefined): CharacterState | null {
  const lives = figure(said);
  if (lives === null || lives === s.progress.lives) return null;
  return { ...s, progress: { ...s.progress, lives } };
}

/** `user-gains`: lives counted onto what the sheet said, and only then. */
export function livesGained(s: CharacterState, g: Groups): CharacterState | null {
  if (!/^additional lives$/.test(g['what'] ?? '')) return null;
  const gained = figure(g['count']);
  if (gained === null || s.progress.lives === null) return null;
  return { ...s, progress: { ...s.progress, lives: s.progress.lives + gained } };
}

/** `user-levels`: the new level, and the maxima it made wrong. */
export function levelled(s: CharacterState, said: string | undefined): CharacterState | null {
  const level = figure(said);
  if (level === null || level === s.progress.level) return null;
  /*
   * A level changes the maxima, and the stat sheet that stated them is
   * now wrong: the first play session reported 165% health for the rest
   * of the evening. Unknown is honest, and every threshold here reads
   * unknown as "do not act" — until the next `st` or `health` says.
   */
  return {
    ...s,
    progress: {
      ...s.progress,
      level,
      expNeeded: neededAt(level, s.progress.exp, s.progress.expTable)
    },
    vitals: { ...s.vitals, hpMax: null, manaMax: null }
  };
}

/** `user-experience`: `exp`'s answer, and the next level's price with it. */
export function experienceStated(s: CharacterState, g: Groups): CharacterState {
  const level = figure(g['level']);
  /*
   * The parenthesised figure is the **price of the next level**, and it
   * is one row of the table for free: `Exp: 228060 Level: 10 Exp needed
   * for next level: 125343 (353403)` — the difference is exactly what is
   * owed (captures/007, and three more in the corpus say the same). It
   * was captured and discarded for as long as this pattern has existed.
   */
  const required = figure(g['required']);
  const stated: ExperienceLevel[] =
    level !== null && required !== null
      ? [{ level: level + 1, experience: required, source: 'realm' }]
      : [];
  const exp = figure(g['exp']);
  return {
    ...s,
    statline: promptExpChecked(s, exp),
    progress: {
      ...s.progress,
      exp,
      level,
      expNeeded: figure(g['needed']),
      expTable: withRealmExperience(s.progress.expTable, stated)
    }
  };
}

/**
 * The prompt's `Exp=` checked against the figure `exp` or the stat sheet just
 * stated. On MajorMUD Plus a quest reward (`<For clensing the altar, you gain
 * 750,000 experience points!>`) reaches `exp` and `st` and never the prompt's
 * `%x`, which stays that much behind (Soul, themajorbbs, 2026-11-10). Every
 * writer keeps `progress.exp - expBehind` equal to what the prompt would print
 * now, so the difference is exact whatever was read last. Unchanged while no
 * prompt has carried `Exp=`.
 */
function promptExpChecked(s: CharacterState, stated: number | null): StatusLineFacts {
  if (stated === null || s.statline.exp === null || s.progress.exp === null) return s.statline;
  const behind = stated - (s.progress.exp - (s.statline.expBehind ?? 0));
  return behind === s.statline.expBehind ? s.statline : { ...s.statline, expBehind: behind };
}

/** `user-experience-table`: the rows the realm stated, or null for a table of none. */
export function experienceTable(s: CharacterState, rows: Rows): CharacterState | null {
  const stated: ExperienceLevel[] = [];
  for (const row of rows) {
    const level = figure(row['level']);
    const experience = figure(row['experience']);
    if (level === null || experience === null) continue;
    stated.push({ level, experience, source: 'realm' });
  }
  if (stated.length === 0) return null;
  return {
    ...s,
    progress: { ...s.progress, expTable: withRealmExperience(s.progress.expTable, stated) }
  };
}

/**
 * `user-gain-experience`: the figure counted onto the progress `before` held.
 * `after` is the fight's reading of the same line (`FightTracker.died`), and
 * its progress is not kept: the kill is the fight's, the figure the sheet's.
 */
export function experienceGained(
  after: CharacterState,
  before: CharacterState,
  said: string | undefined
): CharacterState {
  const gained = figure(said) ?? 0;
  return {
    ...after,
    progress: {
      ...before.progress,
      exp: before.progress.exp === null ? null : before.progress.exp + gained,
      expNeeded:
        before.progress.expNeeded === null ? null : Math.max(0, before.progress.expNeeded - gained),
      expThisSession: before.progress.expThisSession + gained
    }
  };
}

/**
 * `player-status`: the stat sheet's figures over `s`, which already carries
 * what the sheet said is up (`EffectTracker.listed`). The stat sheet is where
 * maxima come from; the status line has none.
 */
export function statSheet(
  s: CharacterState,
  g: Groups,
  record: Pick<BelongingsSink, 'rememberName'>
): CharacterState {
  // The sheet is the one place the realm names the character; the welcome line names the account.
  if (g['first']) record.rememberName(g['first']);
  const level = figure(g['level']) ?? s.progress.level;
  const exp = figure(g['exp']) ?? s.progress.exp;
  return {
    ...s,
    statline: promptExpChecked(s, figure(g['exp'])),
    name: g['first'] ?? s.name,
    fullName: g['first'] ? [g['first'], g['last'] ?? ''].join(' ').trim() : s.fullName,
    race: g['race'] ?? s.race,
    className: g['class'] ?? s.className,
    vitals: {
      ...s.vitals,
      hpMax: figure(g['hpMax']) ?? s.vitals.hpMax,
      manaMax: figure(g['manaMax']) ?? s.vitals.manaMax,
      /*
       * The sheet's own word for the resource — `Kai:` against `Mana:`
       * — which is the same fact the prompt's `KAI=`/`MA=` states, and
       * the sheet says it even on a realm whose prompt omits the field.
       * It is what decides whether the spellbook is asked for with
       * `spells` or `powers`.
       */
      manaType:
        g['resourceWord'] === 'Kai'
          ? 'KAI'
          : g['resourceWord'] === 'Mana'
            ? 'MA'
            : s.vitals.manaType
    },
    progress: {
      ...s.progress,
      level,
      // The figure `exp` stated is for the level it stated it at.
      expNeeded:
        level === null || s.progress.level === null || level === s.progress.level
          ? s.progress.expNeeded
          : neededAt(level, exp, s.progress.expTable),
      lives: figure(g['lives']) ?? s.progress.lives,
      /*
       * The sheet states the running total, and on this realm it is the
       * *only* thing that does: experience is otherwise read from the
       * status line's `Exp=` field, which the live Paradigm server does
       * not send. Vaelor's sheet said `Exp: 34603` while `progress.exp`
       * stayed null — the number was on screen and the client threw it
       * away (measured live, 2026-08-27).
       */
      exp,
      strength: figure(g['strength']) ?? s.progress.strength,
      picklocks: figure(g['picklocks']) ?? s.progress.picklocks,
      // What a blow's size turns on, which `FightLog` records without.
      martialArts: figure(g['martialArts']) ?? s.progress.martialArts,
      magicRes: figure(g['magicRes']) ?? s.progress.magicRes,
      // The rest of the sheet, for the Self card — parsed since the
      // sheet was, kept since 2026-09-03.
      intellect: figure(g['intellect']) ?? s.progress.intellect,
      willpower: figure(g['willpower']) ?? s.progress.willpower,
      agility: figure(g['agility']) ?? s.progress.agility,
      health: figure(g['health']) ?? s.progress.health,
      charm: figure(g['charm']) ?? s.progress.charm,
      perception: figure(g['perception']) ?? s.progress.perception,
      stealthSkill: figure(g['stealth']) ?? s.progress.stealthSkill,
      thievery: figure(g['thievery']) ?? s.progress.thievery,
      traps: figure(g['traps']) ?? s.progress.traps,
      tracking: figure(g['tracking']) ?? s.progress.tracking,
      spellcasting: figure(g['spellcasting']) ?? s.progress.spellcasting,
      armourClass: figure(g['ac']) ?? s.progress.armourClass,
      damageResist: figure(g['dr']) ?? s.progress.damageResist,
      cp: figure(g['cp']) ?? s.progress.cp
    }
  };
}

/**
 * `user-abilities`: the listing, written down as well as published — a
 * listing costs a command, and a client that asked for one and then forgot it
 * on the way out is a client that asks again every launch. Null for a listing
 * with not one readable row. It is the only statement of a quest counter on
 * any realm, and nothing maintains it between two asks, so `at` is kept and
 * drawn.
 */
export function abilitiesListed(
  s: CharacterState,
  rows: Rows,
  at: number,
  record: Pick<BelongingsSink, 'rememberAbilities'>
): CharacterState | null {
  const { sums, spells, complete, stock } = readAbilityListing(rows);
  if (Object.keys(sums).length === 0) return null;
  const worn = wornNames(s.inventory);
  const abilities = {
    sums,
    spells,
    complete,
    at,
    ...(worn === null ? {} : { worn }),
    ...(stock ? { stock } : {})
  };
  record.rememberAbilities(abilities);
  return { ...s, abilities };
}

/** The source `abil <id>` prints a spell's share of an ability under. */
const SPELL_ABILITY_SOURCE = 'spells';

/**
 * `user-ability-row`: one row of `abil <id>`. Only the `spells:` row is kept,
 * as the id's Spell effects figure, stamped in `rowsAt`; the id's sum moves by
 * the difference where the list held both. The other sources' rows state
 * nothing the list does not hold already. Null for a row of another source or
 * an unreadable one.
 */
export function abilityRowStated(
  s: CharacterState,
  g: Record<string, string>,
  at: number,
  record: Pick<BelongingsSink, 'rememberAbilities'>
): CharacterState | null {
  const id = figure(g['id']);
  const value = figure(g['value']);
  if (g['source'] !== SPELL_ABILITY_SOURCE || id === null || value === null) return null;
  // No list yet: the row alone is kept, as a list that enumerated nothing else.
  const list = s.abilities ?? { sums: {}, spells: {}, complete: false, at };
  const before = spellEffectSum(list, id);
  const sum = list.sums[id] ?? (list.complete ? 0 : null);
  const abilities = {
    ...list,
    sums:
      before === null || sum === null ? list.sums : { ...list.sums, [id]: sum + value - before },
    spells: { ...list.spells, [id]: value },
    rowsAt: { ...list.rowsAt, [id]: at }
  };
  record.rememberAbilities(abilities);
  return { ...s, abilities };
}

/**
 * `user-ability-total`: `abil <id>` answered with the id's sum alone. The
 * Spell effects share is the total less what the last list had from every
 * other source, which a spell's recast leaves alone: 14 less Brackle's 10
 * worn is viper form's 4. Only the sum is kept, and the roll stays unread,
 * without a list that held both figures or with other gear worn than when
 * it was read: a ring taken off since would move the share by its own
 * figure. That sum is not the list's, so the list's gear goes with it and
 * no later total is split until the next `abil`. OmniverseBBS prints the
 * share itself (`spells`), and nothing is worked out.
 */
export function abilityTotalStated(
  s: CharacterState,
  g: Record<string, string>,
  at: number,
  record: Pick<BelongingsSink, 'rememberAbilities'>
): CharacterState | null {
  const id = figure(g['id']);
  const value = figure(g['value']);
  if (id === null || value === null) return null;
  const stated = figure(g['spells']);
  // Only a MajorMUD board prints the share beside the total, list or no list.
  const list: AbilitySums = {
    ...(s.abilities ?? { sums: {}, complete: false, at }),
    ...(stated === null ? {} : { stock: true })
  };
  const share = stated ?? spellShareOf(value, list, id, wornNames(s.inventory));
  const sums = { ...list.sums, [id]: value };
  const { worn: _worn, ...unworn } = list;
  const abilities =
    share === null
      ? { ...unworn, sums }
      : {
          ...list,
          sums,
          spells: { ...list.spells, [id]: share },
          rowsAt: { ...list.rowsAt, [id]: at }
        };
  record.rememberAbilities(abilities);
  return { ...s, abilities };
}

/** The spells' share of `total` by the list's other sources; null where they are unread or the gear moved. */
function spellShareOf(
  total: number,
  list: AbilitySums,
  id: number,
  worn: readonly string[] | null
): number | null {
  const spell = spellEffectSum(list, id);
  const sum = listedSum(list, id);
  if (spell === null || sum === null || !sameGear(list.worn, worn)) return null;
  return total - (sum - spell);
}

/** Whether two readings of the worn gear are known and name the same items. */
function sameGear(then: readonly string[] | undefined, now: readonly string[] | null): boolean {
  return (
    then !== undefined &&
    now !== null &&
    then.length === now.length &&
    then.every((name, i) => name === now[i])
  );
}

/** `user-stat-all`: the server's arithmetic, with what it was computed from. */
export function statAll(s: CharacterState, rows: Rows): CharacterState | null {
  const sheet = readStatAll(rows, statedBasis(s));
  return sheet === null ? null : { ...s, stated: keepSheet(s.stated, sheet) };
}

/** The resource the book that answered is spent from: `powers` are Kai, `spells` mana. */
function bookResource(s: CharacterState, book: string | undefined): 'MA' | 'KAI' | null {
  return book === 'powers' ? 'KAI' : book === 'spells' ? 'MA' : s.vitals.manaType;
}

/** `spellbook`: the listing, replacing the whole book. */
export function spellbookListed(
  s: CharacterState,
  rows: Rows,
  book: string | undefined
): CharacterState {
  const spellbook: KnownSpell[] = [];
  for (const row of rows) {
    const name = row['name']?.trim();
    if (!name) continue;
    spellbook.push({
      name,
      short: row['short']?.trim() || null,
      level: figure(row['level']),
      cost: figure(row['cost'])
    });
  }
  return {
    ...s,
    spellbook,
    vitals: { ...s.vitals, manaType: bookResource(s, book) }
  };
}

/** `spellbook-empty`: a book that was read and holds nothing, `[]` and never null. */
export function spellbookEmpty(s: CharacterState, book: string | undefined): CharacterState {
  return {
    ...s,
    spellbook: [],
    vitals: { ...s.vitals, manaType: bookResource(s, book) }
  };
}

/** `user-learns`: one entry appended, onto a book a listing has read. */
export function spellLearned(
  s: CharacterState,
  kind: string | undefined,
  named: string | undefined
): CharacterState | null {
  const name = named?.trim();
  if (!name || (kind !== 'power' && kind !== 'spell')) return null;
  if (s.spellbook === null) return null;
  if (listsSpell(s.spellbook, name)) return null;
  return {
    ...s,
    spellbook: [...s.spellbook, { name, short: null, level: null, cost: null }]
  };
}

/**
 * The carried item the realm says teaches a spell, or null.
 *
 * `Items.Abil-n` holds `LearnSp` with the `Spells` row id in the value
 * beside it — 223 items on the shipped realm — so this is a lookup rather
 * than a guess, and it is the only thing that can connect
 * `You add minor healing to your spellbook!` back to the scroll that was
 * read, since the sentence names no item.
 *
 * Names go through `bareName` for `itemsNamed`'s sake: the index is keyed by
 * the realm's own name and a listing annotates what is in use. Null wherever
 * the answer is not certain — no realm loaded, an item the index does not
 * carry, or a name the realm has never heard of — because the caller's other
 * half stands on its own and an unnecessary removal does not correct itself.
 */
function scrollTeaching(
  world: ScrollWorld | undefined,
  state: CharacterState,
  spellId: number
): string | null {
  if (!world) return null;
  const names = state.inventory.items.map((held) => bareName(held.name));
  const known = world.itemsNamed(names);
  for (const name of names) {
    const row = known[name];
    if (row !== undefined && taughtBy(row).includes(spellId)) return name;
  }
  return null;
}

/**
 * `user-reads-spell`: the book gains an entry and the scroll is gone, each on
 * its own evidence. `spent` is the pack's bookkeeping (`CharacterTracker`'s
 * `packChanges`), told of the scroll before it leaves the state.
 */
export function spellRead(
  s: CharacterState,
  named: string | undefined,
  world: ScrollWorld | undefined,
  spent: (scroll: string) => void
): CharacterState | null {
  const name = named?.trim();
  if (!name) return null;
  /*
   * The realm's own row, which is both halves' key: its id finds the
   * scroll, and its columns fill in the short word, level and cost that
   * a book appended a spell at a time would otherwise be missing until
   * the next listing. Null is *this realm does not name it*, which is a
   * real answer for a derivative and never an error.
   */
  const spell = world?.spellNamed(name) ?? null;
  let next = s;

  const scroll = spell === null ? null : scrollTeaching(world, s, spell.id);
  if (scroll !== null) {
    spent(scroll);
    next = withoutItem(next, scroll, 1);
  }

  next = inTheBook(next, spell?.name ?? name, spell);
  return next === s ? null : next;
}

/**
 * The spell in the book, appended on `user-learns`' terms and for its reason:
 * only onto a book a listing has read, because one spell appended to `null`
 * would publish a book of one and a settings screen reading it would say the
 * character knows nothing else.
 */
function inTheBook(s: CharacterState, name: string, spell: WorldSpell | null): CharacterState {
  if (s.spellbook === null) return s;
  const spellbook = withSpell(s.spellbook, name, spell);
  return spellbook === s.spellbook ? s : { ...s, spellbook: [...spellbook] };
}

/**
 * `user-reads-known`: `You already know how to cast {name}!`. The scroll is
 * kept (`ReadCommand` spends a use only on a spell added), and the book lists
 * the spell, so one missing from it is appended.
 */
export function spellKnown(
  s: CharacterState,
  named: string | undefined,
  world: ScrollWorld | undefined
): CharacterState | null {
  const name = named?.trim();
  if (!name) return null;
  const spell = world?.spellNamed(name) ?? null;
  const next = inTheBook(s, spell?.name ?? name, spell);
  return next === s ? null : next;
}

/** `user-encumbrance`: the bare load line, which arrives on its own after a pick-up. */
export function encumbranceStated(s: CharacterState, g: Groups): CharacterState | null {
  const carried = figure(g['carried']);
  const max = figure(g['max']);
  if (carried === null) return null;
  return {
    ...s,
    inventory: {
      ...s.inventory,
      encumbrance: carried,
      encumbranceMax: max,
      encumbranceWord: g['encumbranceWord']?.trim() || s.inventory.encumbranceWord
    }
  };
}

/** `light-out`: the readied light is gone from the pack. Null when nothing moved. */
export function lightOut(s: CharacterState, item: string | undefined): CharacterState | null {
  if (!item) return null;
  const next = withoutReadied(s, item);
  return next === s ? null : next;
}

/**
 * The experience table, worked out from the realm data when nothing else has.
 *
 * Folded after the reducer rather than in a case, for the reason `trackPlayers`
 * and `trackTally` are: its inputs, the race, the class, the level and the
 * table, are set by several different blocks, and a line in each of them is a
 * chance to forget one.
 *
 * It never overwrites a row the realm stated (`withDerivedExperience`), and it
 * merges rather than switching itself off, since GreaterMUD's `exp` prints no
 * table and the wire only ever states one row. Where the realm's rows
 * contradict the world data, the chain is seeded from those rows instead
 * (`experienceSeed`); where no whole percentage gives every one, nothing is
 * added.
 *
 * The guard is exact rather than cautious: nothing that feeds the sum has
 * moved, so the sum cannot have changed. That matters because this runs on
 * every block, and a status line arrives several times a second.
 */
export function derivedExperience(
  state: CharacterState,
  before: CharacterState,
  world: ExperienceWorld | undefined
): CharacterState {
  const table = state.progress.expTable;
  const level = state.progress.level;
  if (
    state.race === before.race &&
    state.className === before.className &&
    level === before.progress.level &&
    table === before.progress.expTable
  )
    return state;

  if (level === null) return state;
  const database =
    world && state.race !== null && state.className !== null
      ? world.experiencePercent(state.race, state.className)
      : null;
  const seed = experienceSeed(table, database);
  if (seed === null) return state;
  const derived = derivedExperienceTable(seed.percent, level, seed.source);
  if (derived === null) return state;
  const merged = withDerivedExperience(table, derived);
  if (merged === table) return state;
  return { ...state, progress: { ...state.progress, expTable: merged } };
}

/**
 * A prompt read: its figures, whether `pro`'s matcher agreed (null with no
 * matcher), and how much of the line the prompt is.
 */
export interface PromptReading {
  read: StatlineReading;
  exact: boolean | null;
  length: number;
}

/**
 * The status line, read by the template `pro` reported where there is one.
 *
 * Owns the matcher, a fact about the character held server-side, and the flag
 * that asks about a lapse once per report; neither goes on leaving the realm,
 * only at `forget` — a new connection. `mudengine-wire` › *The status line is
 * a template, and the matcher is built from what `pro` reports*.
 */
export class StatusLine {
  /**
   * The matcher built from what `pro` last said the prompt is, or null while
   * the tolerant pattern is the reader (`src/shared/statline.ts` builds it).
   * Kept across leaving the realm: it is a fact about the character, held
   * server-side, and the next `pro` replaces it.
   */
  private statlineMatcher: RegExp | null = null;
  /**
   * A prompt failed that matcher and `pro` has not been asked about it since.
   * Set here, taken by `takeStatlineRequest`, acted on by `Routines` — and
   * armed once per report, so a line that stays different costs one ask.
   */
  private statlineWanted = false;
  private statlineAsked = false;

  /** A new connection: nothing `pro` said about the last one holds. */
  forget(): void {
    this.statlineMatcher = null;
    this.statlineWanted = false;
    this.statlineAsked = false;
  }

  /** A prompt stopped matching what `pro` reported, so `pro` is worth asking again. Cleared by the taking. */
  takeStatlineRequest(): boolean {
    const wanted = this.statlineWanted;
    this.statlineWanted = false;
    return wanted;
  }

  /**
   * The figures off a prompt: by the matcher `pro`'s report built where there
   * is one and the line fits it, else by the tolerant pattern. `exact` is
   * null with no matcher; `length` is how much of `text` the prompt is, so a
   * caller drawing over it knows where the echo begins. Pure — the feed reads
   * a prompt through this the moment it arrives, ahead of the block; the
   * `status-line` case is what arms the re-ask on a lapse.
   */
  readPrompt(text: string): PromptReading | null {
    if (this.statlineMatcher) {
      const match = this.statlineMatcher.exec(text);
      if (match)
        return { read: readingOf(match.groups ?? {}), exact: true, length: match[0].length };
    }
    const match = STATUS_LINE.exec(text);
    if (!match) return null;
    const g = match.groups ?? {};
    const state = g['stateA'] ?? g['stateB'];
    const extra = statusFields(g['fields']);
    return {
      read: {
        hp: figure(g['hp']),
        hpMax: figure(g['hpMax']),
        mana: figure(g['mana']),
        manaMax: figure(g['manaMax']),
        exp: extra.exp ?? null,
        need: extra.need ?? null,
        wealth: extra.wealth ?? null,
        state: state === 'Resting' ? 'resting' : state === 'Meditating' ? 'meditating' : null
      },
      exact: this.statlineMatcher ? false : null,
      length: match[0].length
    };
  }

  /** `status-line`: the in-game discriminator, and every figure the prompt carries. */
  prompt(s: CharacterState, block: Block): CharacterState | null {
    /*
     * Read by the matcher built from what `pro` reported wherever there
     * is one and the line fits it, else by the tolerant pattern the rule
     * typed it with (`readPrompt`). A prompt the exact matcher refuses is
     * the line having changed under the client — another client's `set`,
     * or a suffix the template never stated — and is worth one `pro` per
     * report to find out which; `Routines` sends it. The rule that typed
     * this block is the tolerant pattern, so a null here would be the rule
     * and the reader disagreeing about one line: nothing is claimed.
     */
    const prompt = this.readPrompt(block.text);
    if (!prompt) return null;
    if (prompt.exact === false && !this.statlineAsked) {
      this.statlineWanted = true;
      this.statlineAsked = true;
    }
    const read = prompt.read;
    // A realm that puts the maximum in the prompt says it on every line;
    // one that does not leaves what the stat sheet said alone.
    const hpMax = read.hpMax ?? s.vitals.hpMax;
    const manaMax = read.manaMax ?? s.vitals.manaMax;
    // A `set statline` template has no wildcard for the pool's name, so its
    // `MA=` is literal text: the client's own template printed it over a
    // Mystic's kai (2026-10-03). The prompt fills the pool only while it is
    // unknown; the sheet's `Kai:` and the book that answered decide it.
    const key = prompt.exact === true ? undefined : block.groups['manaType'];
    const manaType = s.vitals.manaType ?? poolNamed(key);
    const agreed = prompt.exact === true;
    const exact = this.statlineMatcher === null ? s.statline.exact : agreed;
    // What `exp` or the sheet last found the prompt's `Exp=` short by
    // (`promptExpChecked`): the prompt's figures are that much out. Unchecked
    // again on entering the realm, where the next `exp` measures it afresh.
    const expBehind = promptExpBehind(s);
    const corrected = expCorrected(read, expBehind);
    return {
      ...s,
      phase: 'in-game',
      statline:
        s.statline.exact === exact &&
        s.statline.exp === read.exp &&
        s.statline.expBehind === expBehind
          ? s.statline
          : { ...s.statline, exact, exp: read.exp, expBehind },
      /*
       * Nobody arrives in the realm sneaking.
       *
       * `leaveRealm` leaves `unknown` behind because "seen" would be a
       * claim about a realm the character is no longer in; walking back
       * into one settles it, and the server settles it the same way —
       * `Player.Sneaking` is not carried across a login. Only on the
       * *transition*, because this case runs on every status line and
       * `sneak` sets `sneaking` mid-session.
       */
      stealth: s.phase === 'in-game' ? s.stealth : 'seen',
      /*
       * Up again, or down — and the status line is the proof, not a clock.
       *
       * A character on the ground is refusing everything until its health
       * is back above zero, and this is the one line that states the
       * figure. Health falling under 1 is the ground whether or not `drops
       * to the ground` printed (`groundedBy`). `read.hp` null is a prompt
       * that carried no health, which says nothing about whether the
       * character is standing (todo 20).
       */
      mortallyWounded: groundedBy(s, read.hp),
      lastStatusAt: block.at,
      /*
       * Each of the three below is the object it was where the prompt moved
       * none of its figures (`unmoved`): every prompt states them, and a new
       * object each time made everything kept by these parts compute again,
       * the odds key and each tab's patch among them (2026-12-14).
       */
      vitals: unmoved(s.vitals, {
        ...s.vitals,
        hp: read.hp,
        mana: read.mana,
        hpMax,
        manaMax,
        manaType,
        resting: read.state === 'resting',
        meditating: read.state === 'meditating'
      }),
      progress: unmoved(s.progress, {
        ...s.progress,
        exp: corrected.exp ?? s.progress.exp,
        // `%X` is an unclamped subtraction and goes negative once the next
        // level is affordable; what is *owed* is then nothing, as `exp`
        // reports it. The raw figure still gates the table row.
        expNeeded: corrected.need === null ? s.progress.expNeeded : Math.max(0, corrected.need),
        expTable: this.tableWithPrompt(s, read),
        // The first status line is when the session's clock starts: it is
        // the moment the realm is provably on the other end.
        realmEnteredAt: s.progress.realmEnteredAt ?? block.at
      }),
      inventory:
        read.wealth !== null
          ? unmoved(s.inventory, { ...s.inventory, wealth: read.wealth })
          : s.inventory
    };
  }

  /** `user-statline`: `pro`'s `Statusline:` row, and the matcher built from it. */
  reported(s: CharacterState, statline: string | undefined): CharacterState | null {
    const reported = statline?.trim() ?? '';
    if (reported.length === 0 || s.statline.reported === reported) return null;
    this.statlineMatcher = statlineMatcher(reported);
    this.statlineAsked = false;
    return { ...s, statline: { ...s.statline, reported, exact: null } };
  }

  /**
   * The next level's price, off a prompt carrying both `Exp=` and `Need=`.
   *
   * `%X` is `GetTotalExpNeededForLevel(Level + 1) - Experience`, so the sum
   * is the realm's own row for the level above — restated on every prompt,
   * which is what turns `EXPERIENCE_CONFIRMED_TO` from a ceiling into a
   * record as a character climbs. Only while something is still owed:
   * `Need=0` is the realm saying the next level is affordable, and `exp + 0`
   * would price it at whatever the character happens to hold. Nothing is
   * rebuilt while the table already holds the row.
   */
  private tableWithPrompt(s: CharacterState, read: StatlineReading): ExperienceTable | null {
    const level = s.progress.level;
    if (level === null || read.exp === null || read.need === null || read.need <= 0) {
      return s.progress.expTable;
    }
    const row: ExperienceLevel = {
      level: level + 1,
      experience: read.exp + read.need,
      source: 'realm'
    };
    const held = s.progress.expTable?.rows.find((entry) => entry.level === row.level);
    if (held?.source === 'realm' && held.experience === row.experience) return s.progress.expTable;
    return withRealmExperience(s.progress.expTable, [row]);
  }
}
