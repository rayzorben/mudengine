/**
 * What Goes First (Ray, 2027-01-02): the order heals, cures and bless spells
 * are tried in, since the server takes one of them a round, and the line under
 * which a heal goes before all of them. `CastOrder` runs it. See
 * `mudengine-automation` › parts/recovery.md.
 *
 * Dependency-free like everything in `shared/`; `config.ts` reads it.
 */
import { fraction } from './values';

/**
 * The cures the client automates, one per condition the tracker keeps a flag
 * for and a spell can end — MegaMUD's `BlindCmd`, `PoisonCmd`, `DiseaseCmd`
 * and `FreedomCmd`. `freedom` answers `held` (todo 810).
 */
export const CURES = ['blindness', 'poison', 'disease', 'freedom'] as const;
export type Cure = (typeof CURES)[number];

/** A row of the order. `cures` is every cure with no row of its own. */
export const CAST_ROWS = ['cures', ...CURES, 'blessings', 'heal'] as const;
export type CastRow = (typeof CAST_ROWS)[number];

const DEFAULT_CAST_ORDER: readonly CastRow[] = ['cures', 'blessings', 'heal'];

/** More bad rounds than this is a line no fight's figure reaches. */
const EMERGENCY_ROUNDS_MAX = 5;

export function isCure(row: CastRow): row is Cure {
  return CURES.some((cure) => cure === row);
}

/** The cures a row casts, in the order an onset is answered; none for the heal and the bless spells. */
export function curesOf(row: CastRow, order: readonly CastRow[]): readonly Cure[] {
  if (isCure(row)) return [row];
  return row === 'cures' ? CURES.filter((cure) => !order.includes(cure)) : [];
}

/**
 * A stated order with every cast in it once. A row left out is put back where
 * the shipped order has it, so no cast is lost to a typo; `cures` goes where
 * all four have rows of their own.
 */
export function normalizeCastOrder(value: unknown): CastRow[] {
  const stated = Array.isArray(value) ? value : [];
  const order: CastRow[] = [];
  for (const each of stated) {
    const row = CAST_ROWS.find((known) => known === each);
    if (row !== undefined && !order.includes(row)) order.push(row);
  }
  const split = CURES.every((cure) => order.includes(cure));
  if (split) return withRest(order.filter((row) => row !== 'cures'));
  return withRest(order.includes('cures') ? order : ['cures', ...order]);
}

/** The bless spells and the heal put back where they are missing. */
function withRest(order: readonly CastRow[]): CastRow[] {
  const healed: CastRow[] = order.includes('heal') ? [...order] : [...order, 'heal'];
  if (healed.includes('blessings')) return healed;
  const at = healed.indexOf('heal');
  return [...healed.slice(0, at), 'blessings', ...healed.slice(at)];
}

/** One row for the cures, where the first of them stood. */
export function joinCures(order: readonly CastRow[]): CastRow[] {
  const at = order.findIndex((row) => row === 'cures' || isCure(row));
  return order.flatMap((row, index): CastRow[] => {
    if (index === at) return ['cures'];
    return row === 'cures' || isCure(row) ? [] : [row];
  });
}

/** A row for each cure, where the one row stood; a cure with its own row already keeps it. */
export function splitCures(order: readonly CastRow[]): CastRow[] {
  return order.flatMap((row): readonly CastRow[] =>
    row === 'cures' ? curesOf(row, order) : [row]
  );
}

/** Bad rounds as a file or a form states them, to the half. */
function emergencyRoundsOf(value: unknown, fallback: number): number {
  const rounds = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(rounds)) return fallback;
  return Math.min(EMERGENCY_ROUNDS_MAX, Math.max(0, Math.round(rounds * 2) / 2));
}

/** `automation.spells`' share of this: the order, and the two lines the emergency heal is drawn from. */
export interface CastOrderSettings {
  /** The order the round's one cast is offered in. Every cast is in it once (`normalizeCastOrder`). */
  castOrder: CastRow[];
  /** Bad rounds in a row from the monsters here that would kill. 0 uses `emergencyBelow` alone. */
  emergencyRounds: number;
  /** The share of health used where a bad round is not known, and for a party member. 0 is no line. */
  emergencyBelow: number;
}

export const DEFAULT_CAST_ORDER_SETTINGS: CastOrderSettings = {
  castOrder: [...DEFAULT_CAST_ORDER],
  emergencyRounds: 2,
  emergencyBelow: 0.4
};

/** What Goes First, read from a file or a draft. */
export function castOrderSettings(raw: Record<string, unknown>): CastOrderSettings {
  const d = DEFAULT_CAST_ORDER_SETTINGS;
  return {
    castOrder: normalizeCastOrder(raw['castOrder']),
    emergencyRounds: emergencyRoundsOf(raw['emergencyRounds'], d.emergencyRounds),
    emergencyBelow: fraction(raw['emergencyBelow'], d.emergencyBelow)
  };
}

/** The share of health each is healed under ahead of everything else. */
export interface EmergencyLine {
  self: number;
  party: number;
  /** The character's own line came from the fight here rather than the percent. */
  fromFight: boolean;
}

/**
 * The line now. `badRound` is what a bad round from the monsters here takes
 * (`Survival.badRound`), null where there is no fight or it is not known.
 */
export function emergencyLine(
  settings: Omit<CastOrderSettings, 'castOrder'>,
  badRound: number | null,
  hpMax: number | null
): EmergencyLine {
  const party = settings.emergencyBelow;
  if (settings.emergencyRounds <= 0 || badRound === null || hpMax === null || hpMax <= 0)
    return { self: party, party, fromFight: false };
  return {
    self: Math.min(1, (settings.emergencyRounds * badRound) / hpMax),
    party,
    fromFight: true
  };
}
