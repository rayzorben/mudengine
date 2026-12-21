/**
 * Whether a character can learn a spell from a scroll, as the server's
 * `Spell.CanPlayerUseSpell` decides it (`read` answers `Unable to learn
 * magic missile!` otherwise, captures/219): the spell's magery type is the
 * class's or 0, its magery level is no higher than the class's, then its
 * `MinLevel`, `MaxLevel` and alignment rows, then its `ReqLevel`.
 *
 * Unknown never refuses: a class whose magery type the world file does not
 * state (one converted before format 55) or an unread level or alignment is
 * `unknown`, and the server's answer settles it.
 *
 * Dependency-free, like everything in `shared/`.
 */
import type { Alignment } from './alignment';
import { LEARN_SPELL_ABILITY, MAX_LEVEL_ABILITY, MIN_LEVEL_ABILITY } from './abilities';
import type { CharacterState, KnownSpell } from './character';
import { alignmentGated, alignmentRefuses } from './gear';
import { abilitySum } from './light';
import type { GearCounter } from './upgrades';
import type { WorldItem, WorldSpell } from './world';

/** Why the server would refuse to teach a spell, in the order it asks. */
export const LEARN_REFUSALS = [
  'magery',
  'magery-level',
  'too-low',
  'too-high',
  'alignment',
  'req-level'
] as const;

export type LearnRefusal = (typeof LEARN_REFUSALS)[number];

export type LearnVerdict =
  { kind: 'learns' } | { kind: 'refused'; why: LearnRefusal } | { kind: 'unknown' };

/** Who is learning, as the server's check reads them; null is unread. */
export interface Learner {
  /** The class row's `MageryType`. */
  mageryType: number | null;
  /** The class row's `MageryLVL`, 0 for a class with none. */
  mageryLevel: number | null;
  level: number | null;
  alignment: Alignment | null;
}

type LearnedSpell = Pick<WorldSpell, 'mageryType' | 'mageryLevel' | 'abilities' | 'level'>;

/** The `Spells` rows an item's `LearnSp` names: what reading it teaches (`ReadCommand`). */
export function taughtBy(item: Pick<WorldItem, 'abilities'>): number[] {
  return (item.abilities ?? []).flatMap(([id, value]) =>
    id === LEARN_SPELL_ABILITY ? [value] : []
  );
}

/** Whether reading the item teaches anything: a scroll is read, never worn. Unknown rows teach nothing. */
export function teaches(item: Pick<WorldItem, 'abilities'> | undefined): boolean {
  return item !== undefined && taughtBy(item).length > 0;
}

/** The server's first two questions: the spell's magery type is the class's or 0, and its magery level is no higher. */
export function mageryRefusal(
  spell: Pick<WorldSpell, 'mageryType' | 'mageryLevel'>,
  mageryType: number,
  mageryLevel: number
): 'magery' | 'magery-level' | null {
  const type = spell.mageryType ?? 0;
  if (type !== 0 && type !== mageryType) return 'magery';
  return (spell.mageryLevel ?? 0) > mageryLevel ? 'magery-level' : null;
}

export function learnVerdict(spell: LearnedSpell, learner: Learner): LearnVerdict {
  let unknown = false;
  if (learner.mageryType === null || learner.mageryLevel === null) unknown = true;
  else {
    const why = mageryRefusal(spell, learner.mageryType, learner.mageryLevel);
    if (why !== null) return { kind: 'refused', why };
  }

  const abilities = spell.abilities ?? [];
  const has = (id: number): boolean => abilities.some(([ability]) => ability === id);
  if (has(MIN_LEVEL_ABILITY) || has(MAX_LEVEL_ABILITY)) {
    const level = learner.level;
    if (level === null) unknown = true;
    else if (has(MIN_LEVEL_ABILITY) && abilitySum(abilities, MIN_LEVEL_ABILITY) > level) {
      return { kind: 'refused', why: 'too-low' };
    } else if (has(MAX_LEVEL_ABILITY) && abilitySum(abilities, MAX_LEVEL_ABILITY) < level) {
      return { kind: 'refused', why: 'too-high' };
    }
  }
  // Unlike an item's, a spell's alignment rows take no threshold from their value: the server uses -50 and 40.
  const gates = abilities.map(([id]) => [id, 0] as const);
  if (alignmentGated(abilities)) {
    if (learner.alignment === null) unknown = true;
    else if (alignmentRefuses(gates, learner.alignment))
      return { kind: 'refused', why: 'alignment' };
  }
  if (spell.level !== undefined && spell.level > 0) {
    if (learner.level === null) unknown = true;
    else if (spell.level > learner.level) return { kind: 'refused', why: 'req-level' };
  }
  return unknown ? { kind: 'unknown' } : { kind: 'learns' };
}

/**
 * What a scroll on a shelf would do for this character: whether every spell
 * it teaches is in the book already (null while the book was never read), and
 * the server's verdict on reading it. `read` walks the scroll's `LearnSp` rows
 * in order and stops at the first it refuses (GreaterMUD `ReadCommand`), so the
 * first refusal is the scroll's; an unknown on any row is the scroll's unknown.
 */
export interface ScrollLesson {
  learned: boolean | null;
  verdict: LearnVerdict;
}

export function scrollLesson(
  spells: readonly (LearnedSpell & Pick<WorldSpell, 'name'>)[],
  learner: Learner,
  book: readonly KnownSpell[] | null
): ScrollLesson | null {
  if (spells.length === 0) return null;
  const learned = book === null ? null : spells.every((spell) => listsSpell(book, spell.name));
  let verdict: LearnVerdict = { kind: 'learns' };
  for (const spell of spells) {
    const each = learnVerdict(spell, learner);
    if (each.kind === 'refused') return { learned, verdict: each };
    if (each.kind === 'unknown') verdict = each;
  }
  return { learned, verdict };
}

/** Whether a book already lists a spell by this name. */
export function listsSpell(book: readonly KnownSpell[], name: string): boolean {
  return book.some((entry) => entry.name.toLowerCase() === name.toLowerCase());
}

/**
 * The book with `name` appended, its short word, level and cost from the
 * realm's row where there is one; the same book where it is listed already.
 */
export function withSpell(
  book: readonly KnownSpell[],
  name: string,
  realm: Pick<WorldSpell, 'short' | 'level' | 'mana'> | null
): readonly KnownSpell[] {
  if (listsSpell(book, name)) return book;
  return [
    ...book,
    { name, short: realm?.short ?? null, level: realm?.level ?? null, cost: realm?.mana ?? null }
  ];
}

/** A scroll a counter sells that teaches a spell the character does not know and is not refused. */
export interface SpellScroll {
  /** The scroll's `Items` row. */
  item: number;
  name: string;
  spell: WorldSpell;
  verdict: Exclude<LearnVerdict, { kind: 'refused' }>;
  /** The counter least out of the way that sells it. */
  sold: GearCounter;
}

/**
 * One spell the Gear card's Spells face offers: the scroll teaching it at the
 * counter least out of the way, and what that counter charges this character.
 */
export interface ScrollOffer {
  /** The scroll's `Items` row and name, as `buy` and `read` take it. */
  item: number;
  name: string;
  spell: string;
  /** The spell's short word, level and mana, from the realm's row; null where it states none. */
  short: string | null;
  level: number | null;
  mana: number | null;
  /** `unknown` where the book or a gate was never read, and the server's answer settles it. */
  verdict: SpellScroll['verdict']['kind'];
  shop: string;
  /** `map/room` of the counter, and the room's own name; null where the world database names none. */
  room: string;
  place: string | null;
  moves: number;
  /** Copper, charm applied; null where the realm does not price it. */
  charged: number | null;
}

/** The character with spells added to its book, and the names that went in. */
export interface Learning {
  state: CharacterState;
  learned: string[];
}
