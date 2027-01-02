/**
 * Spell knowledge that is nobody's wire state: the word a cast sends, and
 * what a spell's ability rows say it can cure — the realm's own marks, read
 * for the settings screen's cure gates.
 *
 * The vocabulary is `abilities.ts`'s, and the rules are from the shipped
 * realm's own cure spells (read 2026-09-01, `resources/world/paradigm.jsonl.gz`):
 *
 * - `cure poison` (19) and `antidote` (31) both carry `CurePoison` (20), and
 *   both also carry `DispellMagic` (73) valued `Poison` (19) — either mark is
 *   the realm saying *cures poison*.
 * - `cure blindness` (87) carries exactly one row: `DispellMagic` (73) valued
 *   `BlindUser` (107).
 * - `cure disease` (150, 223) carries **no disease marker at all** — only
 *   `RemovesSpell` (122) rows naming individual afflictions (`plague`,
 *   `leprosy`, `rotting flesh`), and nothing in the data marks an affliction
 *   as a disease. So there is no sound positive rule, and none is invented: a
 *   spell that "removes ≥ N damage spells" also matches `smite` (which
 *   removes `greater smite` as a combat interlock). The only sound claim is
 *   the **negative** one — a book holding no `RemovesSpell` carrier at all
 *   cannot cure a disease — and that is the only claim `disease` makes.
 *
 * Dependency-free like everything in `shared/`. `WorldSpell` is a *type*,
 * which is erased — see the module-cycle rule in `CLAUDE.md`: a type-only cycle
 * is harmless where a value cycle is not. `abilities.ts` is a value import and
 * safe for the other half of that rule: it imports nothing, so it cannot be
 * the far side of a cycle. `config.ts` (`CURES`) is safe by the same test:
 * it imports nothing from here, which `module-cycle.test.ts` holds.
 */

import {
  abilityHurts,
  abilityMagnitude,
  abilityValues,
  carriesAbility,
  DISPELL_MAGIC_ABILITY,
  HAZARD_ABILITY,
  spellWounds
} from './abilities';
import type { Block } from './blocks';
import { CURES, type Cure } from './castOrder';
import type { SpellsConfig } from './config';
import { buffNames, type ActiveBuff, type KnownSpell } from './character';
import type { WorldSpell } from './world';
import { NIGHT_VISION_ABILITY, pastLighting } from './light';

/**
 * One spell as a cast resolver needs it — `KnownSpell` (the `sp`/`pow`
 * listing) and the realm table's rows both satisfy it structurally, so this
 * module imports neither as a value.
 */
export interface CastableSpell {
  name: string;
  short: string | null;
  /**
   * What one cast costs, where the source states it.
   *
   * Optional because the two sources state it in different columns and only
   * one of them is here: `KnownSpell.cost` is the `sp`/`pow` listing's own
   * figure — **this character's** cost, which is the authoritative one — while
   * the realm table calls it `mana` and is read off `ResolvedSpell.realm`. Null
   * is a row that has one and did not say (a spell learned from the level-up
   * line has only a name); absent is a source with no such column.
   */
  cost?: number | null;
}

/**
 * A configured spell name resolved to the spell itself.
 *
 * **Everything is an entity.** A caster used to be handed three separate
 * projections of one row — an abbreviation, an id, a duration — each through
 * its own callback, so a module that needed a fourth fact about the spell it
 * was about to cast had to be given a fourth lambda, and nothing could ask a
 * question the wiring had not anticipated. What crosses now is the realm's row
 * whole; a caller takes the field it wants off it. `AutoCombat` wants the word,
 * `Blessings` wants the word and the id, and anything that has to know what a
 * cast will cost wants `mana` — which nothing could have asked for before.
 *
 * Both halves are optional and mean different things. `known` is **this
 * character's** listing (`sp` / `pow`) and is the authority on what can be cast
 * at all; `realm` is the shipped table and knows what the listing never states
 * — the level, the mana, what casting it does. A spell in neither is a name
 * this client cannot improve on, and is sent as typed.
 */
export interface ResolvedSpell {
  /** What the options file said, trimmed. */
  configured: string;
  /** The one word a cast sends. See `castWord`. */
  word: string;
  /** The `sp`/`pow` listing's own entry, where this character knows it. */
  known: CastableSpell | null;
  /** The realm table's row, where the realm names it. */
  realm: WorldSpell | null;
}

/**
 * What one cast of this spell costs, or null when nothing has said.
 *
 * The character's own listing first and the realm table second — the same
 * order `castWord` asks them in, and for the same reason: the listing is the
 * wire's own word on *this* character, where the table is what the shipped
 * data says about everybody's. A spell neither source states a cost for is
 * genuinely unpriced, and the caller must not read that as free **or** as
 * unaffordable.
 */
export function spellCost(spell: ResolvedSpell): number | null {
  return spell.known?.cost ?? spell.realm?.mana ?? null;
}

/** Whether a lower-cased word names a spell: its whole name, or the realm's short word for it. */
export function namesSpell(
  spell: { name: string; short?: string | null },
  needle: string
): boolean {
  return spell.name.toLowerCase() === needle || spell.short?.toLowerCase() === needle;
}

/**
 * The spell a configured name means, with everything either source knows.
 *
 * The listing is asked first for the same reason `castWord` asks it first: it
 * is the wire's own word on *this character's* spells, where the realm table is
 * what the shipped data says about every character's.
 */
export function resolveSpell(
  configured: string,
  spellbook: ReadonlyArray<CastableSpell> | null | undefined,
  realmSpell: (name: string) => WorldSpell | null = () => null
): ResolvedSpell {
  const wanted = configured.trim();
  const realm = wanted.length === 0 ? null : realmSpell(wanted);
  // Kept by the book and the name, while the realm's row for it is the same row.
  const book = spellbook ?? NO_BOOK;
  let byName = RESOLVED.get(book);
  if (byName === undefined) {
    byName = new Map();
    RESOLVED.set(book, byName);
  }
  const kept = byName.get(wanted);
  if (kept !== undefined && kept.realm === realm) return kept;
  const needle = wanted.toLowerCase();
  const known = (spellbook ?? []).find((spell) => namesSpell(spell, needle)) ?? null;
  const resolved: ResolvedSpell = {
    configured: wanted,
    word: castWord(wanted, spellbook, () => realm?.short ?? null),
    known,
    realm
  };
  byName.set(wanted, resolved);
  return resolved;
}

/**
 * Each name as resolved against one spellbook, since the book is replaced
 * rather than changed and every buff is matched against every configured
 * spell on every line (2026-11-04: 6% of a status line on the hosted client).
 * A book no state holds any more takes its answers with it.
 */
const RESOLVED = new WeakMap<object, Map<string, ResolvedSpell>>();
const NO_BOOK: readonly CastableSpell[] = [];

/**
 * Every spelling a spell answers to here, lower-cased: as written, the word a
 * cast sends, the book's name and short, and the realm's name.
 */
export function spellingsOf(
  spell: string,
  spellbook: ReadonlyArray<CastableSpell> | null | undefined,
  realmSpell: (name: string) => WorldSpell | null = () => null
): string[] {
  const found = resolveSpell(spell, spellbook, realmSpell);
  const word = found.word.trim().toLowerCase();
  return word.length > 0 ? [...namesOf(found), word] : namesOf(found);
}

/**
 * A landed cast's line after `You`, lower-cased: `You cast harm at tall
 * kobold thief for 15 damage!` reads `cast harm at tall kobold thief`. Null
 * for a blow.
 */
export function castLine(line: string | undefined): string | null {
  const read = (line ?? '').trim().toLowerCase();
  return read.startsWith('cast ') ? read : null;
}

/** A line read for which cast it answers: its type and groups. */
type CastBlock = Pick<Block, 'type' | 'groups'>;

/** MajorMUD's `<caster> moves to cast <spell> upon <target>.`, printed before the roll. */
export function castAnnounced(block: CastBlock): boolean {
  return block.type === 'spell-cast' && block.groups['announced'] !== undefined;
}

/** This character's own cast answered by a line naming its spell: confirmed, or resisted. */
export function ownCastAnswered(block: CastBlock): boolean {
  return (
    (block.type === 'spell-cast' || block.type === 'spell-resisted') &&
    block.groups['caster'] === 'You'
  );
}

/** A line naming the spell that settles this character's cast: confirmed, resisted, or failed. */
export function castSettled(block: CastBlock): boolean {
  return ownCastAnswered(block) || block.type === 'spell-failed';
}

/** This character's own blow that a spell landed: `You cast harm at … for 15 damage!`. */
export function ownCastBlow(block: CastBlock): boolean {
  return (
    block.type === 'user-hits' &&
    block.groups['attacker'] === 'You' &&
    castLine(block.groups['line']) !== null
  );
}

/**
 * Whether a line is a cast's own result — what an instant spell prints where a
 * combat spell prints `*Combat Engaged*` (`TryInvokeSpell`, `Player.cs:6225`):
 * the confirmation, the resist, the fizzle, the immunity, or the blow it lands.
 */
export function isCastResult(block: CastBlock): boolean {
  return castSettled(block) || block.type === 'spell-ineffective' || ownCastBlow(block);
}

/**
 * Which of `spellings` a landed cast's line names, the first that fits, or
 * undefined. Matched against the spellings rather than cut at ` at `, so a
 * name holding `on` or `at` is read whole.
 */
export function castNamed(
  line: string | undefined,
  spellings: readonly string[]
): string | undefined {
  const read = castLine(line);
  return read === null ? undefined : spellings.find((name) => read.startsWith(`cast ${name} `));
}

/** The names a resolved spell goes by, lower-cased, without the cast word. */
function namesOf(spell: ResolvedSpell): string[] {
  return [spell.configured, spell.known?.name, spell.known?.short, spell.realm?.name]
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
    .map((name) => name.trim().toLowerCase());
}

/**
 * Whether two spellings name one spell (todo 829): a configured `bles` and
 * the `bless` the server prints, which, left unmatched, recast a blessing on
 * the retry clock all evening. The character's own book decides where it lists
 * both, the realm's row where it names both, and the names otherwise. A short
 * word is never compared on its own: the realm gives `rcol` to both `resist
 * cold` and `ice shield`. A shared prefix does not match (`bless`, `blessed
 * light`).
 */
export function sameSpell(
  a: string,
  b: string,
  spellbook: ReadonlyArray<CastableSpell> | null | undefined,
  realmSpell: (name: string) => WorldSpell | null = () => null
): boolean {
  const one = resolveSpell(a, spellbook, realmSpell);
  const other = resolveSpell(b, spellbook, realmSpell);
  if (one.configured.toLowerCase() === other.configured.toLowerCase()) return true;
  if (one.known !== null && other.known !== null) return one.known === other.known;
  if (one.realm !== null && other.realm !== null) return one.realm.id === other.realm.id;
  const theirs = namesOf(other);
  return namesOf(one).some((name) => theirs.includes(name));
}

/**
 * Whether `spell` is up, under the name the buff list holds or any other the
 * establishing sentence could have meant (`candidates`): `bless` seen as
 * `chant` is up, and is not cast again.
 */
export function spellIsUp(
  buffs: ReadonlyArray<ActiveBuff>,
  spell: string,
  spellbook: ReadonlyArray<CastableSpell> | null | undefined,
  realmSpell: (name: string) => WorldSpell | null = () => null
): boolean {
  return buffs.some((buff) =>
    buffNames(buff).some((name) => sameSpell(name, spell, spellbook, realmSpell))
  );
}

/**
 * The word a cast actually sends: the realm's short name.
 *
 * The `Cast` command reads **one word** as the spell, and that word is the
 * listing's `Short` column, not a prefix of the name — measured live
 * (2026-09-01, orohost): `c pressure points Vaelor` answers `You do not know
 * how to cast pressure.` with `pres  pressure points` sitting right there in
 * the `powers` listing. So a configured spell is written as its readable
 * whole name and resolved to the short word at the moment of casting.
 *
 * The listing is authoritative — it is the wire's own word on this character's
 * spells — and the realm table answers when the listing has not arrived or
 * names no abbreviation. A name neither can shorten is sent as typed: on a
 * derivative realm with no data and no listing yet, refusing to cast would
 * stand down every heal for want of a lookup, and the server's own refusal is
 * the honest failure.
 */
export function castWord(
  configured: string,
  spellbook: ReadonlyArray<CastableSpell> | null | undefined,
  realmShort: (name: string) => string | null = () => null
): string {
  const wanted = configured.trim();
  if (wanted.length === 0) return wanted;
  const needle = wanted.toLowerCase();
  for (const spell of spellbook ?? []) {
    if (namesSpell(spell, needle)) {
      if (spell.short !== null && spell.short.length > 0) return spell.short;
      // Known to the listing but unabbreviated there — let the realm data try.
      break;
    }
  }
  return realmShort(wanted) ?? wanted;
}

/** `Abil-n` ids, as `abilities.ts` names them. */
const CURE_POISON = 20;
const POISON = 19;
const BLIND_USER = 107;
const REMOVES_SPELL = 122;
const HEALS = 18;
/**
 * `Freedom`: `Spell.cs` strips every active effect whose spell carries
 * `HoldPerson` (74), the one test `CheckForHoldPerson` makes, and prints each
 * one's wear-off line — so the cure is for exactly what `held` records, and
 * its success is the hold's own ending. A presence claim: all eight rows that
 * carry it state zero.
 */
const FREEDOM = 81;

export type AbilityPairs = ReadonlyArray<readonly [number, number]>;

/**
 * Whether a book of known spells can answer each cure the client automates.
 *
 * `poison`, `blindness` and `freedom` are positive claims from unambiguous marks;
 * `disease` is the negative gate described above — true means *might*, false
 * means *certainly not*. The caller passes one ability list per known spell,
 * with `undefined` standing for a spell the realm does not name (a derivative
 * realm, a spell learned from the level-up line): an unnameable spell keeps
 * every gate open, because "the realm cannot say" must never disable a cure.
 */
export type CureGates = Record<Cure, boolean>;

/**
 * What a single spell *serves*, for offering items that could be used on it
 * (todo 19).
 *
 * `cureGates` above answers a different question — *can this book cure X at
 * all* — and deliberately opens every gate for a spell the realm cannot name,
 * because a cure must never be disabled by ignorance. This is the offering
 * side, where the opposite is right: a list of items to choose from must hold
 * only items the realm **says** serve the condition, so an unnameable spell
 * serves nothing rather than everything.
 *
 * `diseased` is the honest weak one. There is no *cure disease* mark; the
 * realm states `RemovesSpell`, a generic dispel, so a row carrying it *might*
 * end a disease. Offered, and it is why the list for disease is long.
 *
 * `held` is the `Freedom` mark, on a spell and on the items that cast one.
 */
export interface SpellServes {
  hp: boolean;
  poisoned: boolean;
  blind: boolean;
  diseased: boolean;
  held: boolean;
  /**
   * A hit that heals the caster by what it takes: `DrainLife` on the row
   * (`vampiric assault`), or a hit whose `EndCast` heals, where `linked` can
   * read that row (`necromantic storm` on the mudrev realm ends in `suck the
   * life force`; fatavatar, 2026-09-28). Todo 841.
   */
  drains: boolean;
}

export function spellServes(
  abilities: AbilityPairs | undefined,
  linked?: (id: number) => AbilityPairs | undefined
): SpellServes {
  const serves = {
    hp: false,
    poisoned: false,
    blind: false,
    diseased: false,
    held: false,
    drains: false
  };
  if (abilities === undefined) return serves;
  let hits = false;
  let endsIn: number | null = null;
  for (const [id, value] of abilities) {
    if (id === HAZARD_ABILITY.drain) serves.drains = true;
    if (id === HAZARD_ABILITY.damage || id === HAZARD_ABILITY.damageWithMr) hits = true;
    if (id === HAZARD_ABILITY.endCast) endsIn = value;
    if (id === HEALS) serves.hp = true;
    if (id === CURE_POISON) serves.poisoned = true;
    if (id === DISPELL_MAGIC_ABILITY && value === POISON) serves.poisoned = true;
    if (id === DISPELL_MAGIC_ABILITY && value === BLIND_USER) serves.blind = true;
    if (id === REMOVES_SPELL) serves.diseased = true;
    if (id === FREEDOM) serves.held = true;
  }
  if (!serves.drains && hits && endsIn !== null && linked !== undefined) {
    serves.drains = (linked(endsIn) ?? []).some(([id]) => id === HEALS);
  }
  return serves;
}

/**
 * What a picker offers a spell for, beyond the conditions it serves: an
 * attack on one monster, an attack on the room, a blessing. Read off the whole
 * row, since each turns on who the spell is aimed at as well as its columns.
 */
export interface SpellUses extends SpellServes {
  /**
   * Aimed at one monster (`Targets` 4 or 8) and wounds it (`spellWounds`):
   * `harm`, `turn undead`. Wider than `weighsAsAttack`, which Auto Choose asks
   * of a spell it must price off its power; a spell the player names is cast
   * as named, so any spell that wounds belongs in the field.
   */
  attacks: boolean;
  /** Aimed at every monster in the room (`Targets` 12) and wounds them: `fireball`. */
  attacksRoom: boolean;
  /** `isBlessing`. */
  blesses: boolean;
}

/**
 * A blessing: a spell that lasts (`Duration`), cast on the caster or a friend.
 * `blessingOf` reads an item's spell by the same rule, so the list a picker
 * offers and the items Auto Choose Blessings weighs agree. `unknown` passes,
 * as for `castsOnSelf`'s other callers.
 */
export function isBlessing(spell: WorldSpell): boolean {
  return (spell.duration ?? 0) > 0 && castsOnSelf(spellTargeting(spell.targets));
}

/**
 * A heal over time: a Heal ability that is not a wound (0 is the spell's own
 * roll) on a spell that lasts, which lands on the cast and on every effect
 * tick (`docs/greatermud/combat.md`). `regeneration`, `righteousness`, `song
 * of life`. One cast is not what it mends, so the instant heal choice leaves
 * it out (issue 33).
 */
export function healsOverTime(spell: Pick<WorldSpell, 'abilities' | 'duration'>): boolean {
  if ((spell.duration ?? 0) <= 0) return false;
  return (spell.abilities ?? []).some(([id, value]) => id === HAZARD_ABILITY.heal && value >= 0);
}

/** `spellServes` over a realm row, its `EndCast` read through `byId`, with `SpellUses`: the one reading the pickers and the automation share. */
export function servesOf(
  spell: WorldSpell,
  byId: (id: number) => WorldSpell | null | undefined
): SpellUses {
  const aim = spellTargeting(spell.targets);
  // A spell the realm cannot name reads `unknown`, and offers the spell to both fields.
  const wounds = spellWounds(spell);
  return {
    ...spellServes(spell.abilities, (id) => byId(id)?.abilities),
    attacks: wounds && (aim === 'enemy' || aim === 'creature' || aim === 'unknown'),
    attacksRoom: wounds && (aim === 'enemies' || aim === 'unknown'),
    blesses: isBlessing(spell)
  };
}

/** Whether the realm's row for a spell heals hit points: a cast that prints no amount is drawn as a heal on it (todo 20261018-1314-01). */
export const spellHeals = (spell: WorldSpell | null | undefined): boolean =>
  spell != null && spellServes(spell.abilities).hp;

/**
 * The condition each cure answers: the settings word (*poison*) to the wire's
 * state and `spellServes`' flag (*poisoned*). One map, read by `Cures` and by
 * the cure fields, so the two cannot disagree.
 */
export const CURE_CONDITION: Readonly<Record<Cure, Exclude<keyof SpellServes, 'hp' | 'drains'>>> = {
  blindness: 'blind',
  poison: 'poisoned',
  disease: 'diseased',
  freedom: 'held'
};

/** `spellServes` over the book, except that a spell the realm cannot name opens every gate. */
export function cureGates(spells: ReadonlyArray<AbilityPairs | undefined>): CureGates {
  const gates: CureGates = { blindness: false, poison: false, disease: false, freedom: false };
  for (const abilities of spells) {
    if (abilities === undefined)
      return { blindness: true, poison: true, disease: true, freedom: true };
    const serves = spellServes(abilities);
    for (const cure of CURES) if (serves[CURE_CONDITION[cure]]) gates[cure] = true;
  }
  return gates;
}

/**
 * The cheapest spell in the book the realm says cures `cure` (`cureGates`'
 * reading of its ability rows), among the targetings `aims` accepts: the
 * character's own cure (`Cures`) or a party member's (`PartyCures`, todo 80).
 * Null where nothing in the book serves.
 */
export function cheapestCure(
  book: readonly KnownSpell[],
  realmSpell: (name: string) => WorldSpell | null,
  cure: Cure,
  aims: (aim: SpellTargeting) => boolean
): string | null {
  let best: { name: string; cost: number } | null = null;
  for (const known of book) {
    const realm = realmSpell(known.name);
    if (realm === null || !aims(spellTargeting(realm.targets))) continue;
    if (!cureGates([realm.abilities ?? []])[cure]) continue;
    const cost = known.cost ?? realm.mana ?? Number.MAX_SAFE_INTEGER;
    if (best === null || cost < best.cost) best = { name: known.name, cost };
  }
  return best?.name ?? null;
}

/**
 * Whether this spell stops the character moving while it lasts.
 *
 * **The server's own test, not a reading of the spell's name.**
 * `ActionFigure.CheckForHoldPerson` asks `GetAbility(HoldPerson)` and nothing
 * else; a move is refused by `Exits.Move` (`inActionFigure.CheckForHoldPerson()`
 * on a `Normal` or `ActionExit` move) before anybody is moved anywhere. So the
 * ability row *is* the definition, and the 60 spells on the shipped realm that
 * carry it are the whole list — `knockdown`, `entangle`, `thick webbing`,
 * `freeze`, `hold person`, `paralyze`, `chain`, `gust of wind`, `roar` and the
 * rest, which no naming rule would have gathered and no memory of MajorMUD
 * would have got right.
 *
 * The ability id is `HAZARD_ABILITY.holdPerson` rather than a second literal
 * here: `menace.ts` already prices a round of it, and a number that decides
 * two things in two spellings is the pair this codebase keeps together
 * everywhere else.
 *
 * `undefined` abilities is a realm that does not say — a derivative realm, a
 * pre-v14 conversion — and answers false, which never holds a walk. The
 * refusal on the wire is what catches those: see `CharacterTracker`'s
 * `spell-onset` case.
 */
export function holdsMovement(spell: Pick<WorldSpell, 'abilities'> | null | undefined): boolean {
  return carriesAbility(spell?.abilities, HAZARD_ABILITY.holdPerson);
}

/**
 * Whether a spell confuses — `ActionFigure.CheckConfusion` tests one
 * ability, `Confusion` (71), on every effect up, and a hit throws the
 * command away. `holdsMovement`'s shape, for the same reason: the sentences
 * are message data, the ability is the realm's own word (todo 05).
 */
export function confuses(spell: Pick<WorldSpell, 'abilities'> | null | undefined): boolean {
  return carriesAbility(spell?.abilities, HAZARD_ABILITY.confusion);
}

/**
 * Whether a spell stuns: its `Confusion` (71) is 100% or more, so
 * `CheckConfusion` throws away every command until the spell wears off. A 0
 * takes the spell's power, as every ability does (`abilityMagnitude`):
 * Paradigm's `stunned` is `[71, 0]` at power 100, `blasts` `[71, 50]`.
 */
export function stuns(spell: Pick<WorldSpell, 'abilities' | 'power'> | null | undefined): boolean {
  return abilityValues(spell?.abilities, HAZARD_ABILITY.confusion).some(
    (value) => abilityMagnitude(value, spell?.power) >= 100
  );
}

/**
 * Whether a spell frightens: `GMUDAbilityType.Fear` (60) rolls on the cast and
 * on every spell tick to move the target through a random exit it could walk
 * (`Spell.cs`, the `Fear` case). `holdsMovement`'s shape, for its reason
 * (todo 66).
 */
export function frightens(spell: Pick<WorldSpell, 'abilities'> | null | undefined): boolean {
  return carriesAbility(spell?.abilities, HAZARD_ABILITY.fear);
}

/**
 * Whether a spell poisons: `GMUDAbilityType.Poison` (19) takes health on every
 * tick for the duration (`Spell.cs`, the `Poison` case), and the party list
 * prints `P` on the target's row while it lasts. Its onset is the realm's
 * message data (`You feel dizzy and weak!` for `spits`), so it is read off the
 * ability row as `holdsMovement` is.
 */
export function poisons(spell: Pick<WorldSpell, 'abilities'> | null | undefined): boolean {
  return carriesAbility(spell?.abilities, HAZARD_ABILITY.poison);
}

/**
 * Whether a spell blinds whoever it lands on, two ways the realm states:
 * `BlindUser` (107), which the server answers with `You are blind.` in place
 * of every room, and an `Illu` on the target darker than −`darkest`
 * (`tuning.light.ignoreDarkerThan`), which no light lifts, so every room is
 * `pitch black`. Globe of darkness (440) is the second: `Illu` −9999, and the
 * realm's room line for it is `They are blind!` (message 1312, GitHub #16).
 * A plague's −200 only darkens, and a torch still reads the room.
 */
export function blinds(
  spell: Pick<WorldSpell, 'abilities'> | null | undefined,
  darkest: number
): boolean {
  return (
    carriesAbility(spell?.abilities, HAZARD_ABILITY.blind) ||
    abilityValues(spell?.abilities, NIGHT_VISION_ABILITY).some((illu) =>
      pastLighting(illu, darkest)
    )
  );
}

/**
 * Whether a spell up on somebody takes health on every tick: it states a
 * duration and carries an ability that wounds (`abilityHurts`: damage, drain,
 * poison or a negative heal).
 * On Paradigm `rotting flesh` is damage 6 for 10 ticks: Rayzor lost 6 a tick
 * from `You are rotting!` to `The disease dies down.` (OCI, 2026-11-07), and
 * `spits` is poison, 1 a tick under `You feel dizzy and weak!`. Of the 162
 * such rows none only heals: plagues, poisons, drains, drowning, burns, and
 * `invigorate`, a heal that rolls -4 to 3.
 */
export function hurtsEachTick(
  spell: Pick<WorldSpell, 'abilities' | 'duration' | 'power'> | null | undefined
): boolean {
  if (spell === null || spell === undefined || (spell.duration ?? 0) <= 0) return false;
  return (spell.abilities ?? []).some(([ability, value]) =>
    abilityHurts(ability, value, spell.power)
  );
}

/**
 * Who a spell may be cast on, from `Spells.Targets`.
 *
 * The realm records this in a column the database documents nowhere, so the
 * reading is derived from the shipped data itself rather than from another
 * client's source — and it is stated here, once, so a correction reaches every
 * realm without reconverting one.
 *
 * Read 2026-09-02 over the **learnable** rows of both engines, which is the
 * population a picker actually offers (289 spells on `gmud20230902.mdb`, 238 on
 * the stock `data-v1.11p.mdb`). The two agree on every value:
 *
 * | Targets | What is in it | Read as |
 * |---|---|---|
 * | absent | a spell the realm cannot name | `unknown` |
 * | 0 | `annointed hands`, `sacrifice`, `song of ugliness` | `player`: another player, never the caster |
 * | 1 | `magic armour`, `barkskin`, `shadowform`, `way of the swan` | `self` |
 * | 2 | `minor healing`, `bless`, `cure poison`, `mend`, `resist fire` | `friendly` — self or another |
 * | 4 | `turn undead`, `enslave`, `charm animal`, `exorcism` | `creature` |
 * | 7 | `detect magic`, `song of lore` | `other` |
 * | 8 | `magic missile`, `lightning bolt`, `harm`, `curse` | `enemy` |
 * | 11 | `wizard knock` | `other` |
 * | 12 | `fireball`, `swarm`, `stinking cloud`, `paralyze` | `enemies` |
 * | 13 | `healing rain`, `holy aura`, `chant`, `mass frenzy` | `party` — everyone friendly at once |
 *
 * The two that decide anything here are **1 and 2**, and they are the reason
 * this exists: `way of the swan` is a self heal and `minor healing` is not, and
 * with the column unread a party-heal field would offer both — which sends
 * `c swan <name>` once a round for a refusal the server prints in the room.
 *
 * `unknown` is a value this table has never seen, and it is deliberately not a
 * refusal: a derivative realm may number its own column differently, and a
 * picker that emptied itself on an unrecognised number would be unusable there.
 */
export type SpellTargeting =
  'self' | 'friendly' | 'player' | 'party' | 'creature' | 'enemy' | 'enemies' | 'other' | 'unknown';

export function spellTargeting(targets: number | undefined | null): SpellTargeting {
  /*
   * Absent is `unknown`, deliberately, and never `self`: reading a spell the
   * realm cannot name as `self` makes `castsBare` true, so a *party* heal
   * configured with it would be cast with the member's name dropped, healing
   * the caster instead of the person who is dying. `unknown` keeps every
   * picker open and sends the name, which is what the configuration asked for.
   *
   * Zero is the server's `User`, one other player (menace.ts quotes the enum):
   * a bare `anno` is answered `You must specify a target for that spell!`
   * (GitHub #17) and `anno <own name>` heals nobody (the user, 2026-12-17).
   * Kept in the world file since format 93; five learnable stock rows hold it.
   */
  if (targets === undefined || targets === null) return 'unknown';
  switch (targets) {
    case 0:
      return 'player';
    case 1:
      return 'self';
    case 2:
      return 'friendly';
    case 13:
      return 'party';
    case 4:
      return 'creature';
    case 8:
      return 'enemy';
    case 12:
      return 'enemies';
    case 6:
    case 7:
    case 11:
      return 'other';
    default:
      return 'unknown';
  }
}

/**
 * Whether the caster is a target this spell accepts.
 *
 * `unknown` says yes, for the reason above: an unrecognised number is the
 * client's ignorance and must not take a field away from somebody on a realm
 * this build has never seen.
 */
export function castsOnSelf(targeting: SpellTargeting): boolean {
  return (
    targeting === 'self' ||
    targeting === 'friendly' ||
    targeting === 'party' ||
    targeting === 'unknown'
  );
}

/**
 * Whether somebody *else* is a target this spell accepts.
 *
 * `self` is the one answer that is a no, and it is the whole point of the
 * column: a self-only spell in the party-heal field is a command sent once a
 * round to be refused out loud in the room.
 */
export function castsOnOthers(targeting: SpellTargeting): boolean {
  return (
    targeting === 'friendly' ||
    targeting === 'player' ||
    targeting === 'party' ||
    targeting === 'unknown'
  );
}

/** Whether a monster, or every monster in the room, is a target this spell accepts. `unknown` says yes, as above. */
export function castsOnEnemies(targeting: SpellTargeting): boolean {
  return targeting === 'enemy' || targeting === 'enemies' || targeting === 'unknown';
}

/**
 * Whether a cast at a named target should send the name at all.
 *
 * A `party` spell (`healing rain`) is cast bare and reaches everyone friendly
 * in the room; naming somebody on one is a word the `Cast` command does not
 * want. Everything else that can reach another person takes the name.
 */
export function castsBare(targeting: SpellTargeting): boolean {
  return targeting === 'self' || targeting === 'party';
}

/**
 * The health share below which a heal is cast: a different floor in a fight,
 * when one is set.
 *
 * MegaMUD's `HpHealAtt%`, and its own documentation says why: a heal cast at
 * 80% mid-fight is a round spent not hitting anything, and the round is what
 * the fight is made of. 0 means *use the ordinary floor for both*, which is
 * what the heal did before the field existed, so the default changes nothing.
 * Read by `AutoHeal` and by the fight the room appraisal runs, which must heal
 * as the automation would.
 */
export function healFloor(
  spells: Pick<SpellsConfig, 'healBelow' | 'healBelowInCombat'>,
  inCombat: boolean
): number {
  return inCombat && spells.healBelowInCombat > 0 ? spells.healBelowInCombat : spells.healBelow;
}

/**
 * The share of mana a heal may not go below, in a fight or out of one: the
 * health pair's shape, applied to mana (issue 11). 0 in combat means *use the
 * ordinary floor for both*, so the default changes nothing. Read by `AutoHeal`
 * and by the fight the room appraisal runs.
 */
export function healManaFloor(
  spells: Pick<SpellsConfig, 'healMinMana' | 'healMinManaInCombat'>,
  inCombat: boolean
): number {
  return inCombat && spells.healMinManaInCombat > 0
    ? spells.healMinManaInCombat
    : spells.healMinMana;
}

/**
 * The one heal, blessing or cure a round the server allows (todo 823), as the
 * casters see it. `CastRound` keeps it; see `mudengine-automation` ›
 * *One heal, blessing or cure a round*.
 */
export interface CastGate {
  /** Whether a cast sent now would be this round's only one. Asked at the send. */
  mayCast(spell: string): boolean;
  /**
   * A heal, blessing or cure went out. `refund` takes the caster's own clocks
   * back. A gate that reads the server's answers calls it when that cast is
   * answered `You have already cast a spell this round!`: it was not cast, so
   * its cooldown is not owed. A gate that reads none never calls it. Null
   * for a caster that reads the answer to its own cast (`AutoInvoke`).
   */
  noteCast(spell: string, refund: (() => void) | null): void;
  /**
   * The server threw that cast away before reading it (a fumble: confusion,
   * a stun among them), so the round it spent is the character's again.
   */
  noteFumbled(): void;
}

/** A gate that never closes and reads no answer, for a caster built with none: its clocks stay as spent. */
export const OPEN_CAST_GATE: CastGate = {
  mayCast: () => true,
  noteCast: () => {},
  noteFumbled: () => {}
};

/**
 * Sets a caster's clock and returns what takes it back: the value it had
 * before, restored only while the clock still holds this one, so a later
 * cast's stamp is never undone by an earlier cast's fumble.
 */
export function stamped<K, V>(clock: Map<K, V>, key: K, value: V): () => void {
  const had = clock.has(key);
  const before = clock.get(key);
  clock.set(key, value);
  return () => {
    if (clock.get(key) !== value) return;
    if (had) clock.set(key, before as V);
    else clock.delete(key);
  };
}

/**
 * The three hooks a gated cast's intent carries, one spelling for every
 * caster: asked at the send, spent when it leaves (`spend` is the caster's
 * own clocks), given back when the server threw it away unread (todo 58).
 * `spend` returns what takes its clocks back (2026-12-10, Festus): a blessing
 * a stun threw away kept its retry clock, and waited 30 seconds to go again.
 * The gate is handed the same give-back for a cast the server refused
 * (2026-12-11, Rayzor): a refused `gdhe` kept the heal's cooldown through the
 * next round, and a cure for a party member took that round's cast.
 * `refusal` is `'own'` for a caster that reads that answer itself.
 */
export function gatedCast(
  gate: CastGate,
  spell: string,
  spend: () => () => void,
  refusal: 'refunded' | 'own' = 'refunded'
): { stillWanted: () => boolean; onSent: () => void; onFumbled: () => void } {
  let giveBack: (() => void) | null = null;
  return {
    stillWanted: () => gate.mayCast(spell),
    onSent: () => {
      const back = spend();
      giveBack = back;
      gate.noteCast(spell, refusal === 'refunded' ? back : null);
    },
    onFumbled: () => {
      giveBack?.();
      giveBack = null;
      gate.noteFumbled();
    }
  };
}
