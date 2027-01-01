/**
 * The blessings kept up on this character and its party, as the options file
 * states them (`automation.spells.blessings`): the row's shape and how a row
 * is read. Out of `config.ts` (todo 20) the way `loops.ts` and `mobRules.ts`
 * are; `Blessings` (`src/main/automation/`) casts them.
 *
 * Dependency-free like everything in `shared/`.
 */
import { healthFraction } from './automation';
import { asCastUntil, type CastUntil } from './castUntil';
import { monstersHere, restingOrMeditating, type CharacterState } from './character';
import { bool, fraction, int, isRecord, str } from './values';

/** Whom a blessing is cast on: this character, or every listed party member. */
export const BLESSING_TARGETS = ['self', 'party'] as const;

export type BlessingTarget = (typeof BLESSING_TARGETS)[number];

export interface BlessingConfig {
  /**
   * The whole spell name, as `c` wants it — and the row's identity: the key
   * it is coalesced and remembered by. There is deliberately no separate
   * display name. The list first shipped with one, and the first person to
   * use it typed the spell into the name box, left the spell box empty, and
   * lost the row to the silent no-spell filter below — two words for one
   * thing is a form that invites exactly that.
   */
  spell: string;
  target: BlessingTarget;
  /** Fraction of maximum mana below which this blessing waits. 0 never waits. */
  minMana: number;
  /**
   * Recast this before healing when both are due — for the shield a caster
   * dies without. Default off: a heal answers a number that is already bad.
   */
  prioritizeOverHeal: boolean;
  /**
   * Allow the recast mid-fight, in the combat band. Off, it waits for
   * `*Combat Off*`. Defaults on for `self` and off for `party` when absent,
   * because a follower's shield mid-fight is its own business and a cast on
   * somebody else's round is a command the fight paid for.
   */
  inCombat: boolean;
  /**
   * Allow the cast while resting or meditating with nothing here that could
   * be fought. Off, the row waits for the rest to end; a monster in the room
   * casts it as usual. Default off (the user, 2026-12-21).
   */
  whileResting: boolean;
  /**
   * Party rows only: the recast interval, since a member's wear-off lands on
   * *their* screen (the `@bless-expired` notification, where both ends run
   * mudengine, is what upgrades that to event-driven). Absent on a self row
   * and ignored there: the character's own wear-off frames drive the recast,
   * and the watchdog behind unreadable endings is the duration *measured*
   * from earlier cast→wear-off pairs — never the realm's `Dur` column, whose
   * units nothing on hand establishes, and never a number typed here.
   */
  fallbackSeconds?: number;
  /**
   * Self rows only: cast again while the `abil` list's Spell effects show
   * this ability under the figure (*Cast Until*, `castUntil.ts`). A party
   * row carries none, since a member's list is on their screen.
   */
  until?: CastUntil;
  /**
   * Self rows only: cast only while health is under this fraction of maximum
   * (issue 33), for a spell that heals on every tick, like `regeneration`. Absent casts it at
   * any health, as a row always has.
   */
  belowHealth?: number;
}

/** The row a self blessing nobody listed is cast by: recast mid-fight, as a self row is by default. */
export function selfRow(spell: string, minMana: number): BlessingConfig {
  return {
    spell,
    target: 'self',
    minMana,
    prioritizeOverHeal: false,
    inCombat: true,
    whileResting: false
  };
}

/** The floor on a blessing's fallback clock: a typo must not cast every tick. */
export const BLESSING_FALLBACK_MIN_S = 30;
/** More blessings than this is a list nobody typed. */
const MAX_BLESSINGS = 16;

/**
 * A blessing without a spell is dropped rather than defaulted: the spell is
 * both what is sent and the key the row is coalesced and remembered by, and
 * it has no value that means anything when absent. Two rows naming one spell
 * **and one target** are one row — the first wins, since the order is the
 * priority. The same spell on `self` and on `party` is two legitimate rows:
 * they recast on different mechanisms (the wear-off frame against the
 * member's clock), and folding them would silently drop whichever was typed
 * second. `inCombat` defaults by target — a self-shield mid-fight is the
 * point, a cast on somebody else's round is a command the fight paid for —
 * and the fallback clock exists only on party rows: a self row's watchdog is
 * measured, not configured.
 */
export function normalizeBlessings(value: unknown): BlessingConfig[] {
  if (!Array.isArray(value)) return [];
  const blessings: BlessingConfig[] = [];
  for (const entry of value) {
    if (blessings.length >= MAX_BLESSINGS) break;
    if (!isRecord(entry)) continue;
    const spell = str(entry['spell'], '').trim();
    if (spell.length === 0) continue;
    const target: BlessingTarget = entry['target'] === 'party' ? 'party' : 'self';
    const until = target === 'self' ? asCastUntil(entry['until']) : undefined;
    const belowHealth = target === 'self' ? fraction(entry['belowHealth'], 0) : 0;
    if (
      blessings.some(
        (row) => row.spell.toLowerCase() === spell.toLowerCase() && row.target === target
      )
    )
      continue;
    blessings.push({
      spell,
      target,
      minMana: fraction(entry['minMana'], 0),
      prioritizeOverHeal: bool(entry['prioritizeOverHeal'], false),
      inCombat: bool(entry['inCombat'], target === 'self'),
      whileResting: bool(entry['whileResting'], false),
      ...(target === 'party'
        ? { fallbackSeconds: int(entry['fallbackSeconds'], 300, BLESSING_FALLBACK_MIN_S, 86_400) }
        : {}),
      ...(until !== undefined ? { until } : {}),
      ...(belowHealth > 0 ? { belowHealth } : {})
    });
  }
  return blessings;
}

/**
 * The health share a self row waits at, being at or over its `belowHealth`;
 * null where it does not wait. An unread figure never holds it: unknown is
 * the unsafe case, and the row is a heal.
 */
export function healthHeldAt(row: BlessingConfig, state: CharacterState): number | null {
  const share = healthFraction(state);
  return row.belowHealth !== undefined && share !== null && share >= row.belowHealth ? share : null;
}

/**
 * Whether a row waits out the rest: the character is resting or meditating,
 * nothing here could be fought (someone unknown counts as a monster), and the
 * row is not cast while resting.
 */
export function waitsOutTheRest(row: BlessingConfig, state: CharacterState): boolean {
  return !row.whileResting && restingOrMeditating(state.vitals) && !monstersHere(state);
}

/**
 * The self blessings `Blessings` is about to cast: kept up, down or lapsed,
 * and above their mana floor. `AutoInvoke` reads it so an item is not used
 * just ahead of a cast that takes its blessing off.
 */
export interface BlessingsDue {
  /** The due rows' spells, as the rows spell them. */
  selfDue(state: CharacterState): readonly string[];
}

/** Nothing is about to be cast. */
export const NO_BLESSINGS_DUE: BlessingsDue = { selfDue: () => [] };

/**
 * What became of asking `st` about a blessing still listed past the time it
 * lasts (`Routines.askSheetOverdue`, read by `Blessings`): `asked` now, `soon`
 * where one went out inside the floor between two and this is asked again, or
 * `off` where the client is not asking and the blessing is cast instead.
 */
export type SheetAsk = 'asked' | 'soon' | 'off';

/**
 * Where the self rows kept up under `autoChooseBlessings` come from
 * (`BlessingChoice`): the port `Blessings` composes, refreshed and put down
 * with it.
 */
export interface BlessingSource {
  /** The chosen self rows, or null where nothing was chosen and the list stands. */
  chosen(): readonly BlessingConfig[] | null;
  /** The armour spells the choice was made beside, each at the mana floor that keeps its heals back. */
  standing(): readonly BlessingConfig[];
  /** Every character change: what is hunted may have moved. */
  refresh(state: CharacterState): void;
  reset(): void;
}
