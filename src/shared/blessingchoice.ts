/**
 * Which self blessings pay for the fight being hunted, within the mana the
 * character can spare after its heals (`automation.spells.autoChooseBlessings`).
 *
 * Each candidate is weighed by running the fight with it up against the
 * fight without (`run`, the session's simulator, the same seed both ways).
 * Below `safeAbove` survival the survival gained decides; otherwise the exp
 * rate, the spot's cycle (`SpotEstimate`) rebuilt: combat time by
 * the change in rounds, rest by the change in health lost, the upkeep as
 * meditation time, and never faster than the respawn clock. A safe fight with
 * no spot (a lair in the room, a loop, nothing hunted) has no cycle, so the
 * time a fight takes decides: its rounds and the rest that wins back the
 * health it cost, as a share of the bare fight's. Chosen greedily
 * by gain per mana an hour, each step weighed against the set so far. Mana
 * an hour is income (regeneration, and meditation in the cycle's wait) less
 * the heals the fight still costs; an unknown income is a refusal, never a
 * figure. A carried item that blesses (`use <item>`) is a candidate beside
 * the spellbook: the same spell from both is kept up once. See
 * mudengine-automation › *Recovery*.
 *
 * Dependency-free, like everything in `shared/`.
 */
import { selfRow, type BlessingConfig } from './blessings';
import { exclusive, type BlessingEffect } from './blessingeffects';
import type { UiLookup } from './i18n';
import type { WorldSpell } from './world';

/** Why a blessing, or the whole choice, came to nothing. */
export const BLESSING_REFUSALS = [
  /** Nothing is hunted and no lair is here, and nothing was chosen before. */
  'no-fight',
  /** The fight cannot be run for this character (an unread sheet, an unpriced foe). */
  'unrun',
  /** The fight is still being run. */
  'pending',
  /** Mana regeneration is not known: no budget can be kept. */
  'unknown-mana',
  /** Nothing is hunted, so a fight is weighed by its time, and how fast resting heals is not known. */
  'unknown-rest',
  /** No spell in the book and no carried item weighs anything the fight reads. */
  'no-candidates',
  /** The cast's odds cannot be worked out, so neither can its upkeep. */
  'unknown-cost',
  /** Neither a measured duration nor the realm's states how long it stays up. */
  'unknown-duration',
  /** It takes off a blessing already chosen, or that one takes it off. */
  'exclusive',
  /** The same spell is already chosen, from the spellbook or another item. */
  'same-spell',
  /** It blesses only while worn, it is in the pack, and there is no plan to put it on. */
  'not-worn',
  /** An item in the pack whose swap would cost more commands an hour than a swap may. */
  'swap-too-often',
  /** Up, the fight goes no better by enough to pay for it. */
  'no-gain',
  /** Its upkeep would leave the heals short of mana. */
  'over-budget'
] as const;

export type BlessingRefusal = (typeof BLESSING_REFUSALS)[number];

/**
 * Where a blessing comes from: a spell in the book, cast by the player's own
 * row where the list has one, or a carried item, used.
 */
export type BlessingVia =
  { kind: 'book'; row: BlessingConfig | null } | { kind: 'item'; item: string; hand: ItemHand };

/**
 * Whether `use` takes the item as it is carried. `use` refuses a weapon or
 * armour that is not worn; one in the pack is put on for the cast and what
 * it took the place of put back (`useFromPackSteps`), `commands` more than
 * the `use`; one whose slot is unknown waits to be worn.
 */
export type ItemHand =
  { kind: 'ready' } | { kind: 'swap'; commands: number } | { kind: 'not-worn' };

/** How a chosen blessing is kept up: a row `Blessings` casts, or an item `AutoInvoke` uses. */
export type BlessingCast = { kind: 'book'; row: BlessingConfig } | { kind: 'item'; item: string };

/** A self blessing the character could keep up. */
export interface BlessingCandidate {
  /** Its identity: the whole spell name for a book spell, the item's name for an item. */
  name: string;
  spell: WorldSpell;
  effect: BlessingEffect;
  /** Mana a cast is expected to cost, failures included (`castOdds`); null unknown. */
  cost: number | null;
  /** How long it stays up: measured on the wire, else the realm's `Dur` in ticks. */
  duration: { seconds: number; from: 'measured' | 'realm' } | null;
  via: BlessingVia;
}

/** One run of the fight: what the simulator measured over its trials. */
export interface FightRun {
  survives: number;
  /** Rounds a fight took, the mean. */
  rounds: number;
  /** Health down when a fight ended, the mean (`Survival.lostMean`). */
  lostMean: number;
  /** Heals cast a fight, the mean. */
  heals: number;
}

/** The hunted spot's cycle, from its estimate (`SpotEstimate`). */
export interface SpotCycle {
  expPerHour: number;
  cycleSeconds: number;
  combatSeconds: number;
  restSeconds: number;
  /** Standing for the respawn; over 0 means the clock bounds the cycle. */
  waitSeconds: number;
  /** Fights a cycle: the rooms the lap stops in. */
  fights: number;
}

/** Mana coming back. */
export interface ManaIncome {
  /** Standing, an hour. */
  perHour: number;
  /** Meditating, a second. */
  meditatingPerSecond: number;
}

/** A blessing kept up unweighed, and the row it is cast by. */
export type StandingBlessing = BlessingCandidate & { row: BlessingConfig };

export interface BlessingChoiceInput {
  candidates: readonly BlessingCandidate[];
  /**
   * The armour spells kept up whatever is chosen (`armourSpells`): every run
   * has them up, their upkeep is spent first, and what cancels one is passed
   * over. None when omitted.
   */
  standing?: readonly StandingBlessing[];
  /**
   * The fight with these blessings up and nothing else (none: the bare
   * character), or `pending` while it is being run, or null where it cannot be.
   */
  run(set: readonly BlessingCandidate[]): FightRun | 'pending' | null;
  /** The hunted spot's cycle; null weighs survival alone. */
  cycle: SpotCycle | null;
  income: ManaIncome | null;
  /** What one cast of the heal the fight is run with costs; null where none is cast. */
  healCost: number | null;
  /** The share of fights survived over which the exp rate decides. */
  safeAbove: number;
  /** The least gain worth an upkeep: survival in shares, exp or a fight's time as a share of the bare figure. */
  minGain: number;
  manaMax: number | null;
  /** Health a second the bare character wins back resting, which prices the health a fight costs in time; null unknown. */
  restPerSecond: number | null;
  /** Heal casts a derived row's mana floor keeps affordable after the blessing. */
  healReserve: number;
  /** The realm's round, seconds: the server's over its speed (`atSpeed`), as the income's ticks are. */
  roundSeconds: number;
  /** The most commands an hour a swap from the pack may spend keeping its blessing up. */
  swapCommandsPerHour: number;
}

export interface BlessingPick {
  candidate: BlessingCandidate;
  /** What it added when chosen: survival in shares, exp an hour, or seconds off a fight and its rest. */
  gain: number;
  /** Mana an hour it costs to keep up. */
  upkeepPerHour: number;
  cast: BlessingCast;
}

export type BlessingChoice =
  | { kind: 'refused'; why: BlessingRefusal }
  | {
      kind: 'chosen';
      /** What decided. */
      by: BlessingMeasure;
      picks: BlessingPick[];
      /** The standing armour spells' rows, their mana floors raised as a pick's is. */
      standing: BlessingConfig[];
      passed: Array<{ name: string; why: BlessingRefusal }>;
      /** Mana an hour left over once the picks and the heals are paid. */
      spare: number;
    };

/**
 * What a blessing is weighed by: survival where the fight is not safe, the
 * exp rate where it is and the spot's cycle is known, else the time a fight
 * and the rest after it take.
 */
export type BlessingMeasure = 'survival' | 'exp' | 'time';

/**
 * What Auto Choose Blessings last decided, as the Spells page draws it: a row
 * per blessing kept up (what it adds, its upkeep, where it is cast from) and
 * per one passed over (and why), or the refusal and what is kept instead.
 * In words, since main composes them for the notice too.
 */
export interface BlessingChoiceView {
  /** The room whose fight it was chosen for; null where nothing was hunted. */
  room: string | null;
  picks: string[];
  passed: string[];
  /** Why nothing was chosen, and what is cast instead; null where a choice was made. */
  refused: string | null;
}

/** The last choice, for the Spells page; null while Auto Choose Blessings is off or has said nothing. */
export interface BlessingChoiceReport {
  view(): BlessingChoiceView | null;
}

/**
 * The view as sentences: the choice and what was passed over, or the refusal.
 * Main joins them into the notice; the Spells page draws one paragraph each.
 */
export function choiceSentences(
  { room, picks, passed, refused }: BlessingChoiceView,
  t: UiLookup
): string[] {
  if (refused !== null)
    return [
      room === null
        ? t('automation.blessing.refusedNoFight', { refused })
        : t('automation.blessing.refused', { room, refused })
    ];
  const chose =
    picks.length === 0
      ? t('automation.blessing.choseNone', { room: room ?? '' })
      : t('automation.blessing.chose', { room: room ?? '', picks: picks.join('; ') });
  return passed.length === 0
    ? [chose]
    : [chose, t('automation.blessing.passed', { passed: passed.join('; ') })];
}

interface Weighed {
  candidate: BlessingCandidate;
  upkeep: number;
}

/** Mana an hour a blessing takes to keep up; 0 where its cost or how long it lasts is not known. */
function upkeepOf({ cost, duration }: BlessingCandidate): number {
  return cost === null || duration === null || duration.seconds <= 0
    ? 0
    : (cost * 3600) / duration.seconds;
}

export function chooseBlessings(input: BlessingChoiceInput): BlessingChoice {
  const standing = input.standing ?? [];
  const bare = input.run(standing);
  if (bare === 'pending') return { kind: 'refused', why: 'pending' };
  if (bare === null) return { kind: 'refused', why: 'unrun' };
  if (input.income === null) return { kind: 'refused', why: 'unknown-mana' };
  if (input.candidates.length + standing.length === 0)
    return { kind: 'refused', why: 'no-candidates' };
  const income = input.income;

  const passed = new Map<string, BlessingRefusal>();
  const eligible: Weighed[] = [];
  for (const candidate of input.candidates) {
    const hand = candidate.via.kind === 'item' ? candidate.via.hand : null;
    if (hand?.kind === 'not-worn') passed.set(candidate.name, 'not-worn');
    else if (candidate.cost === null) passed.set(candidate.name, 'unknown-cost');
    else if (candidate.duration === null || candidate.duration.seconds <= 0)
      passed.set(candidate.name, 'unknown-duration');
    // The swap's commands, once a lapse, against the budget walking and fighting share.
    else if (
      hand?.kind === 'swap' &&
      (hand.commands * 3600) / candidate.duration.seconds > input.swapCommandsPerHour
    )
      passed.set(candidate.name, 'swap-too-often');
    else eligible.push({ candidate, upkeep: upkeepOf(candidate) });
  }

  const cycle = input.cycle;
  const by: BlessingMeasure =
    bare.survives <= input.safeAbove ? 'survival' : cycle !== null ? 'exp' : 'time';
  const rest = input.restPerSecond;
  if (by === 'time' && (rest === null || rest <= 0))
    return { kind: 'refused', why: 'unknown-rest' };
  const value = (run: FightRun, upkeep: number): number | null => {
    switch (by) {
      case 'survival':
        return run.survives;
      case 'exp':
        return expPerHour(cycle!, bare, run, upkeep, income);
      // The upkeep costs no time here: `spareOf` keeps it inside what comes back standing.
      case 'time':
        return rest === null ? null : -(run.rounds * input.roundSeconds + run.lostMean / rest);
      default: {
        const never: never = by;
        return never;
      }
    }
  };
  const standingUpkeep = standing.reduce((total, each) => total + upkeepOf(each), 0);
  const spareOf = (run: FightRun, upkeep: number): number =>
    income.perHour +
    meditatedInWait(cycle, income) -
    healsPerHour(input, run) -
    standingUpkeep -
    upkeep;

  const picks: BlessingPick[] = [];
  let upkeep = 0;
  const first = value(bare, 0);
  // The bare fight's own measure unknown: nothing can be weighed against it.
  if (first === null) return { kind: 'refused', why: 'unrun' };
  // Survival is a share already; the exp rate and a fight's time are weighed against the bare figure.
  const threshold = by === 'survival' ? input.minGain : input.minGain * Math.abs(first);
  let current = first;
  let spare = spareOf(bare, 0);
  for (;;) {
    let best: { weighed: Weighed; gain: number; worth: number; spare: number } | null = null;
    let pending = false;
    for (const weighed of eligible) {
      const { candidate } = weighed;
      if (picks.some((pick) => pick.candidate === candidate)) continue;
      const up = [...standing, ...picks.map((pick) => pick.candidate)];
      const clash = clashOf(candidate, up);
      if (clash !== null) {
        passed.set(candidate.name, clash);
        continue;
      }
      const run = input.run([...up, candidate]);
      if (run === 'pending') {
        pending = true;
        continue;
      }
      if (run === null) {
        passed.set(candidate.name, 'unrun');
        continue;
      }
      const total = upkeep + weighed.upkeep;
      const after = value(run, total);
      const gain = after === null ? Number.NEGATIVE_INFINITY : after - current;
      if (gain < threshold || gain <= 0) {
        passed.set(candidate.name, 'no-gain');
        continue;
      }
      const left = spareOf(run, total);
      if (left < 0) {
        passed.set(candidate.name, 'over-budget');
        continue;
      }
      const worth = weighed.upkeep > 0 ? gain / weighed.upkeep : Number.POSITIVE_INFINITY;
      if (best === null || worth > best.worth) best = { weighed, gain, worth, spare: left };
    }
    if (pending) return { kind: 'refused', why: 'pending' };
    if (best === null) break;
    const { candidate } = best.weighed;
    passed.delete(candidate.name);
    picks.push({
      candidate,
      gain: best.gain,
      upkeepPerHour: best.weighed.upkeep,
      cast: castFor(candidate, input)
    });
    upkeep += best.weighed.upkeep;
    current += best.gain;
    spare = best.spare;
  }
  return {
    kind: 'chosen',
    by,
    picks,
    standing: standing.map((each) => reserved(each.row, each, input)),
    passed: [...passed].map(([name, why]) => ({ name, why })),
    spare
  };
}

/**
 * The exp rate with a set up: the spot's cycle with its combat scaled by the
 * rounds, its rest by the health lost, the upkeep meditated back, and the
 * respawn clock as the floor. Null where the upkeep outruns meditation.
 */
function expPerHour(
  cycle: SpotCycle,
  bare: FightRun,
  run: FightRun,
  upkeepPerHour: number,
  income: ManaIncome
): number | null {
  const combat =
    bare.rounds > 0 ? (cycle.combatSeconds * run.rounds) / bare.rounds : cycle.combatSeconds;
  const rest =
    bare.lostMean > 0 ? (cycle.restSeconds * run.lostMean) / bare.lostMean : cycle.restSeconds;
  const work =
    cycle.cycleSeconds -
    cycle.waitSeconds -
    cycle.combatSeconds -
    cycle.restSeconds +
    combat +
    rest;
  // The share of every second spent meditating the upkeep back.
  const share =
    upkeepPerHour <= 0
      ? 0
      : income.meditatingPerSecond > 0
        ? upkeepPerHour / 3600 / income.meditatingPerSecond
        : 1;
  if (share >= 1) return null;
  const floor = cycle.waitSeconds > 0 ? cycle.cycleSeconds : 0;
  const seconds = Math.max(work / (1 - share), floor);
  return seconds > 0 ? (cycle.expPerHour * cycle.cycleSeconds) / seconds : null;
}

/** Mana an hour meditated back while standing for the respawn. */
function meditatedInWait(cycle: SpotCycle | null, income: ManaIncome): number {
  if (cycle === null || cycle.cycleSeconds <= 0) return 0;
  return (cycle.waitSeconds * income.meditatingPerSecond * 3600) / cycle.cycleSeconds;
}

/**
 * Mana an hour the heals take: heals a fight, fights an hour, a cast's cost.
 * Without a cycle the fights are back to back, the most a fight can cost.
 */
function healsPerHour(input: BlessingChoiceInput, run: FightRun): number {
  if (input.healCost === null || run.heals <= 0) return 0;
  const fightsPerHour =
    input.cycle !== null && input.cycle.cycleSeconds > 0
      ? (input.cycle.fights * 3600) / input.cycle.cycleSeconds
      : 3600 / Math.max(input.roundSeconds, run.rounds * input.roundSeconds);
  return run.heals * fightsPerHour * input.healCost;
}

/**
 * Why a candidate cannot join the set chosen so far, or null: the same spell
 * is up once whatever casts it, and a `RemovesSpell` row takes the other off
 * at each cast (`takesOff`, one way), whether a book or an item cast it. The
 * choice keeps such a pair apart either way: its upkeep prices one cast a
 * lapse, and the pair needs the stripped one cast again after every recast.
 */
function clashOf(
  candidate: BlessingCandidate,
  chosen: readonly BlessingCandidate[]
): 'same-spell' | 'exclusive' | null {
  if (chosen.some((each) => each.spell.id === candidate.spell.id)) return 'same-spell';
  if (chosen.some((each) => exclusive(each.spell, candidate.spell))) return 'exclusive';
  return null;
}

/**
 * How a chosen blessing is kept up. An item is used by name. A book spell is
 * cast by the player's own row where the hand list has one, its mana floor
 * raised to keep `healReserve` heals affordable after the cast; otherwise by a
 * self row recast mid-fight, as a self row is by default.
 */
function castFor(candidate: BlessingCandidate, input: BlessingChoiceInput): BlessingCast {
  const { via } = candidate;
  switch (via.kind) {
    case 'item':
      return { kind: 'item', item: via.item };
    case 'book':
      return {
        kind: 'book',
        row: reserved(via.row ?? selfRow(candidate.name, 0), candidate, input)
      };
    default: {
      const never: never = via;
      return never;
    }
  }
}

/** A row with its mana floor raised to keep `healReserve` heals affordable after the cast. */
function reserved(
  row: BlessingConfig,
  { cost }: BlessingCandidate,
  { manaMax, healReserve, healCost }: BlessingChoiceInput
): BlessingConfig {
  const reserve = (cost ?? 0) + healReserve * (healCost ?? 0);
  const floor = manaMax === null || manaMax <= 0 ? 0 : Math.min(1, reserve / manaMax);
  return { ...row, minMana: Math.max(row.minMana, floor) };
}
