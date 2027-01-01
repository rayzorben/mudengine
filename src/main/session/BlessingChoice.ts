/**
 * Which self blessings are kept up under `automation.spells.autoChooseBlessings`
 * (todo 10): the fight being hunted (AutoHunt's spot, else the lair in the
 * room, else the last choice stands), the spellbook's self blessings and the
 * carried items that bless as candidates (`blessingCandidates.ts`), and
 * `chooseBlessings` over runs of that fight, each set up in `survivalSliceMs`
 * slices and run by the simulator, as `OddsBook` runs them. Every run is on
 * the bare character (`bareStateOf`), so a buff going up or down asks for
 * none again. `blessingsFor` builds `Blessings` and `AutoInvoke` with this as
 * their source. See mudengine-automation › *Recovery*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { AutoInvoke, type InvokeSources } from '../automation/AutoInvoke';
import { Blessings, type BlessingsDeps } from '../automation/Blessings';
import { BlessRound } from '../automation/BlessRound';
import type { RoundClock } from '../automation/RoundClock';
import type { Routines } from '../automation/Routines';
import type { AutoHunt } from '../automation/AutoHunt';
import type { CommandQueue } from '../automation/CommandQueue';
import type { SessionModule } from '../automation/Module';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { WorldGraph } from '../world/WorldGraph';
import {
  bookCandidates,
  itemCandidates,
  standingCandidates,
  unweighedRows,
  type CandidatePricing
} from './blessingCandidates';
import { choiceView, refusalView } from './blessingWords';
import type { Errands } from './Errands';
import type { FightCharacter, FightSetup } from './FightSetup';
import type { SafetyDecision } from '../../shared/automation';
import type { BelongingsSink } from '../../shared/belongings';
import type { BlessingConfig, BlessingSource } from '../../shared/blessings';
import {
  choiceSentences,
  chooseBlessings,
  type BlessingCandidate,
  type BlessingChoice as Choice,
  type BlessingChoiceReport,
  type BlessingChoiceView,
  type BlessingRefusal,
  type FightRun,
  type ManaIncome,
  type SpotCycle
} from '../../shared/blessingchoice';
import { bareStateOf, sumEffects } from '../../shared/blessingeffects';
import { armourSpells } from '../../shared/armourSpells';
import {
  fightHere,
  ownAlignment,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import {
  atSpeed,
  restingHealthPerSecond,
  sittingPerSecond,
  type HuntingSpot
} from '../../shared/hunting';
import type { ChosenItems } from '../../shared/invoke';
import { measuredManaRate, NO_MANA_WATCH, watchMana, type ManaWatch } from './manaregen';
import { statedNow } from '../../shared/stated';
import type { FightSimulator } from '../../shared/simulator';
import type { Survival, SurvivalInput } from '../../shared/survival';
import { OPEN_CAST_GATE, sameSpell } from '../../shared/spellcraft';
import { regeneration } from '../../shared/prowess';
import { prowessSheetOf } from '../../shared/verdict';
import { lairKey, parseLair, roomId, type WorldRoom, type WorldSpell } from '../../shared/world';
import type { NoticeSink } from '../../shared/decisionSettings';

export interface BlessingChoiceParts {
  readonly tracker: Pick<CharacterTracker, 'current'>;
  readonly world:
    | Pick<WorldGraph, 'spellNamed' | 'byId' | 'lairEntities' | 'itemsNamed' | 'spellById'>
    | undefined;
  readonly errands: Pick<
    Errands,
    'fitness' | 'realmClass' | 'realmSpeed' | 'gearHandsOf' | 'gearSlotOf'
  >;
  readonly setup: Pick<FightSetup, 'blessed' | 'foes' | 'settingsKey'>;
  readonly hunt: Pick<AutoHunt, 'quarry'>;
  readonly simulator: FightSimulator;
}

export interface BlessingChoiceSession {
  config(): AutomationConfig;
  /** This character's measured duration of its own cast, in seconds; null unmeasured. */
  learnedDuration(spell: string): number | null;
  decided(decision: SafetyDecision): void;
}

/** The fight the choice is made for. */
interface Fight {
  key: string;
  room: WorldRoom;
  draw: number;
  cycle: SpotCycle | null;
}

/** A run asked for: the bare character and the fight it was asked against, and the set. */
interface Job {
  bare: CharacterState;
  fight: Fight;
  set: readonly BlessingCandidate[];
}

const ACTION = 'bless';

export class BlessingChoice
  implements SessionModule, BlessingSource, ChosenItems, BlessingChoiceReport
{
  private readonly tracker: BlessingChoiceParts['tracker'];
  private readonly world: BlessingChoiceParts['world'];
  private readonly errands: BlessingChoiceParts['errands'];
  private readonly setup: BlessingChoiceParts['setup'];
  private readonly hunt: BlessingChoiceParts['hunt'];
  private readonly simulator: FightSimulator;
  /** The rows chosen, or null where the list stands. */
  private rows: readonly BlessingConfig[] | null = null;
  /** The armour spells the last choice was made beside, their floors raised for the heals. */
  private armour: readonly BlessingConfig[] = [];
  /** The carried items chosen, or null where `invokeWith` stands. */
  private items: readonly string[] | null = null;
  /** The last fight chosen for, kept while nothing is hunted. */
  private fight: Fight | null = null;
  /** What the last choice was made from; the same again asks nothing. */
  private context: string | null = null;
  /** Runs of the fight, by fight and set, oldest first. Null is a fight that cannot be run. */
  private readonly runs = new Map<string, FightRun | null>();
  private readonly jobs = new Map<string, Job>();
  /** Runs with the simulator, by key, and how to drop each. */
  private readonly running = new Map<string, () => void>();
  private slice: NodeJS.Immediate | null = null;
  private mana: ManaWatch = NO_MANA_WATCH;
  /** The last thing said, so a refusal or a choice is said once. */
  private said: string | null = null;
  /** The last choice or refusal, for the Spells page. */
  private shown: BlessingChoiceView | null = null;

  constructor(
    parts: BlessingChoiceParts,
    private readonly session: BlessingChoiceSession
  ) {
    this.tracker = parts.tracker;
    this.world = parts.world;
    this.errands = parts.errands;
    this.setup = parts.setup;
    this.hunt = parts.hunt;
    this.simulator = parts.simulator;
  }

  /** The rows `Blessings` keeps up while the switch is on; null keeps the list. */
  chosen(): readonly BlessingConfig[] | null {
    return this.rows;
  }

  /** The armour rows whose raised floors `Blessings` casts by; which are cast is its own reading. */
  standing(): readonly BlessingConfig[] {
    return this.armour;
  }

  /**
   * The items `AutoInvoke` uses while the switch is on; null keeps
   * `invokeWith`. Asked here rather than in `AutoInvoke`, which reads only its
   * own two settings.
   */
  chosenItems(): readonly string[] | null {
    const config = this.session.config();
    return config.enabled && config.spells.autoChooseBlessings ? this.items : null;
  }

  /**
   * The last choice or refusal, shown with the master switch off as well: the
   * choice is a reading of the fight, and only the invoke (`chosenItems`) is
   * the action the switch holds. Null while the chooser's own switch is off.
   */
  view(): BlessingChoiceView | null {
    const config = this.session.config();
    return config.spells.autoChooseBlessings ? this.shown : null;
  }

  /**
   * Every character change, beside the odds book. The mana sample and the
   * choice are kept with the master switch off too; nothing here sends.
   */
  refresh(state: CharacterState): void {
    const config = this.session.config();
    if (!config.spells.autoChooseBlessings) return;
    this.mana = watchMana(this.mana, sampleOf(state), tuning().spells.manaRegenGapSeconds);
    const world = this.world;
    if (world === undefined || state.phase !== 'in-game') return;

    // Nothing hunted and no lair here: the last choice stands, and nothing is run.
    const fight = this.fightOf(state, world);
    if (fight === null) {
      if (this.fight === null) this.refuse('no-fight', null);
      return;
    }
    this.fight = fight;

    const spellOf = (name: string): WorldSpell | null => world.spellNamed(name) ?? null;
    const bare = bareStateOf(state, spellOf);
    const own = config.spells.blessings.filter((row) => row.target === 'self');
    const pricing = this.pricingOf(bare);
    const priced = pricing === null ? [] : this.candidatesOf(bare, pricing, own, spellOf, world);
    const unweighed =
      bare.progress.level === null ? [] : unweighedRows(bare, bare.progress.level, own, spellOf);
    // Kept up whatever is chosen, so priced and not weighed.
    const armour = config.spells.armourSpells
      ? armourSpells({
          book: bare.spellbook,
          level: bare.progress.level,
          alignment: ownAlignment(bare),
          buffs: state.buffs,
          kept: unweighed,
          own,
          minMana: config.spells.armourMinMana,
          spellOf
        }).rows
      : [];
    const standing = pricing === null ? [] : standingCandidates(armour, pricing, spellOf);
    const candidates = priced.filter(
      ({ name, via }) =>
        via.kind !== 'book' ||
        !armour.some((row) => sameSpell(row.spell, name, bare.spellbook, spellOf))
    );
    const income = incomeOf(state, this.mana, this.errands.realmSpeed);
    const base = [
      this.errands.fitness(bare),
      this.setup.settingsKey(bare),
      fight.key,
      fight.draw
    ].join('#');
    const context = [
      base,
      this.errands.realmSpeed,
      JSON.stringify(fight.cycle),
      JSON.stringify(income),
      // The choice's own settings: an edit chooses again.
      [
        config.spells.blessMinGain,
        config.spells.blessHealReserve,
        config.spells.blessSwapCommandsPerHour
      ].join(','),
      JSON.stringify(priced.map(({ name, cost, duration, via }) => [name, cost, duration, via])),
      JSON.stringify(standing.map(({ row, cost, duration }) => [row, cost, duration])),
      JSON.stringify(unweighed)
    ].join('#');
    if (context === this.context && this.jobs.size === 0 && this.running.size === 0) return;
    this.context = context;

    const first = this.setup.blessed(bare, null);
    const choice = chooseBlessings({
      candidates,
      standing,
      run: (set) => this.runOf(bare, fight, base, set),
      cycle: fight.cycle,
      income,
      healCost: first?.heal?.cost ?? null,
      safeAbove: config.combat.safeOddsAbove,
      minGain: config.spells.blessMinGain,
      manaMax: bare.vitals.manaMax,
      restPerSecond: first === null ? null : this.restPerSecond(first),
      healReserve: config.spells.blessHealReserve,
      roundSeconds: atSpeed(tuning().hunting, this.errands.realmSpeed).roundSeconds,
      swapCommandsPerHour: config.spells.blessSwapCommandsPerHour
    });
    this.take(choice, fight, unweighed);
  }

  /** Health a second the character wins back resting, at the realm's ticks; null where its regeneration is not known. */
  private restPerSecond({ sheet, family }: FightCharacter): number | null {
    const regen = regeneration(sheet, this.errands.realmClass().mageryType, family);
    return restingHealthPerSecond(regen, atSpeed(tuning().hunting, this.errands.realmSpeed));
  }

  reset(): void {
    this.cancel();
    this.rows = null;
    this.armour = [];
    this.items = null;
    this.fight = null;
    this.context = null;
    this.runs.clear();
    this.jobs.clear();
    this.mana = NO_MANA_WATCH;
    this.said = null;
    this.shown = null;
  }

  dispose(): void {
    this.reset();
  }

  /** AutoHunt's spot, else a lair in the room; null where neither is. */
  private fightOf(
    state: CharacterState,
    world: NonNullable<BlessingChoiceParts['world']>
  ): Fight | null {
    const spot = this.hunt.quarry;
    if (spot !== null) {
      const room = spot.rooms
        .map((each) => world.byId(each.id))
        .find((each) => each?.lair !== undefined);
      if (room !== undefined) return fightAt(room, cycleOf(spot));
    }
    const { map, number } = state.room;
    if (map === null || number === null) return null;
    const here = world.byId(roomId(map, number));
    return here?.lair === undefined ? null : fightAt(here, null);
  }

  /**
   * The spellbook's blessings this character can cast on itself at its level,
   * and the carried items that bless, each with its cost and how long it lasts.
   */
  private candidatesOf(
    bare: CharacterState,
    pricing: CandidatePricing,
    own: readonly BlessingConfig[],
    spellOf: (name: string) => WorldSpell | null,
    world: NonNullable<BlessingChoiceParts['world']>
  ): BlessingCandidate[] {
    return [
      ...bookCandidates(bare, pricing, own, spellOf),
      ...itemCandidates(bare, pricing, world, {
        handsOf: (name) => this.errands.gearHandsOf(name),
        slotOf: (name) => this.errands.gearSlotOf(name)
      })
    ];
  }

  /** What a spell is priced by for this character; null while its level is not known. */
  private pricingOf(bare: CharacterState): CandidatePricing | null {
    const level = bare.progress.level;
    if (level === null) return null;
    const { combat, magery, crits, rounds, family } = this.errands.realmClass();
    return {
      level,
      sheet: prowessSheetOf(bare, { combat, magery, crits, rounds }),
      family,
      speed: this.errands.realmSpeed,
      learnedDuration: (spell) => this.session.learnedDuration(spell)
    };
  }

  /** A run kept, or `pending` with the run queued for the next slice. */
  private runOf(
    bare: CharacterState,
    fight: Fight,
    base: string,
    set: readonly BlessingCandidate[]
  ): FightRun | 'pending' | null {
    const key = `${base}#${set
      .map((each) => each.name)
      .sort()
      .join('+')}`;
    const kept = this.runs.get(key);
    if (kept !== undefined) return kept;
    if (!this.jobs.has(key) && !this.running.has(key)) {
      this.jobs.set(key, { bare, fight, set });
      this.schedule();
    }
    return 'pending';
  }

  private schedule(): void {
    if (this.slice !== null) return;
    this.slice = setImmediate(() => {
      this.slice = null;
      this.work();
    });
  }

  private cancel(): void {
    if (this.slice !== null) clearImmediate(this.slice);
    this.slice = null;
    for (const drop of this.running.values()) drop();
    this.running.clear();
  }

  /** Sets runs up until the slice is spent, each to the simulator; one with no fight is kept now. */
  private work(): void {
    const began = performance.now();
    const budget = tuning().menace.survivalSliceMs;
    let kept = false;
    for (const [key, job] of this.jobs) {
      if (performance.now() - began >= budget) break;
      this.jobs.delete(key);
      const input = this.inputOf(job);
      if (input === null) {
        this.keep(key, null);
        kept = true;
        continue;
      }
      this.running.set(
        key,
        this.simulator.run(input, (survival) => {
          this.running.delete(key);
          this.keep(key, survival === null ? null : fightRunOf(survival));
          this.chooseAgain();
        })
      );
    }
    if (this.jobs.size > 0) this.schedule();
    if (kept) this.chooseAgain();
  }

  /** Chooses again with what has been run. */
  private chooseAgain(): void {
    this.context = null;
    this.refresh(this.tracker.current);
  }

  /** The job's fight as the simulator takes it; null where none can be set up. */
  private inputOf({ bare, fight, set }: Job): SurvivalInput | null {
    const world = this.world;
    const character = this.setup.blessed(bare, sumEffects(set.map((each) => each.effect)));
    if (world === undefined || character === null) return null;
    const met = world
      .lairEntities(fight.room)
      .map((entity) => ({ name: entity.name, subject: entity }));
    if (met.length === 0) return null;
    return { ...character, ...this.setup.foes(bare, character, met, 'arriving'), draw: fight.draw };
  }

  /** Remembered, the oldest forgotten past `blessChoiceRuns`. */
  private keep(key: string, run: FightRun | null): void {
    this.runs.set(key, run);
    const cap = tuning().spells.blessChoiceRuns;
    for (const oldest of this.runs.keys()) {
      if (this.runs.size <= cap) break;
      this.runs.delete(oldest);
    }
  }

  /**
   * The picks, and `unweighed` cast as listed: a spell whose effect no run
   * reads is cast from the player's own row (Festus, 2026-11-30: protection
   * from evil went uncast all session).
   */
  private take(choice: Choice, fight: Fight, unweighed: readonly BlessingConfig[]): void {
    if (choice.kind === 'refused') {
      if (choice.why !== 'pending') this.refuse(choice.why, fight);
      return;
    }
    this.rows = [
      ...choice.picks.flatMap(({ cast }) => (cast.kind === 'book' ? [cast.row] : [])),
      ...unweighed
    ];
    this.armour = choice.standing;
    this.items = choice.picks.flatMap(({ cast }) => (cast.kind === 'item' ? [cast.item] : []));
    this.say(
      choiceView(
        choice,
        fight.room.name,
        unweighed.map((row) => row.spell)
      ),
      true
    );
  }

  /** Refused: the last choice stands where there is one, the list otherwise. */
  private refuse(why: BlessingRefusal, fight: Fight | null): void {
    this.say(refusalView(why, fight?.room.name ?? null, this.rows !== null), false);
  }

  private say(view: BlessingChoiceView, acted: boolean): void {
    const message = choiceSentences(view, t).join(' ');
    this.shown = view;
    if (this.said === message) return;
    this.said = message;
    // Recorded and shown on the Spells page, never printed in the console (user, 2026-11-30).
    this.session.decided({
      at: Date.now(),
      action: ACTION,
      because: acted ? message : t('automation.blessing.because'),
      acted,
      ...(view.refused === null ? {} : { refused: view.refused })
    });
  }
}

/**
 * `Blessings` and `AutoInvoke` with the choice as their source, built together
 * as `fightBook` builds the odds book with its setup, and the choice as the
 * Spells page reads it.
 */
export function blessingsFor(
  // The tracker also says whether `st` lists a spell while it is up, as its own sheet reading does.
  parts: BlessingChoiceParts & { tracker: Pick<CharacterTracker, 'current' | 'sheetLists'> },
  deps: Omit<BlessingsDeps, 'source' | 'learnedDuration' | 'sheetLists' | 'askSheet'> & {
    readonly queue: CommandQueue;
    /** Who asks `st` about a blessing still listed past the time it lasts. */
    readonly sheet: Pick<Routines, 'askSheetOverdue'>;
    /** A fight asked for or still swinging, which a blessing or a swap must not go out into. */
    readonly signs: FightSigns;
    /** The uses left on each charged item (todo 44). */
    readonly charges: InvokeSources['charges'];
    /** The rounds' beat, which a blessing cast in a fight is timed to (`BlessRound`). */
    readonly rounds: Pick<RoundClock, 'next'>;
    /** `Belongings.recallSpellDuration`, read at the point of use: the store arrives with `useRealm`. */
    measured: BelongingsSink['recallSpellDuration'];
  },
  session: Omit<BlessingChoiceSession, 'learnedDuration'> & { notice: NoticeSink },
  automation: AutomationConfig
): { blessings: Blessings; invoke: AutoInvoke; choice: BlessingChoiceReport } {
  const { queue, charges, measured, rounds, sheet, ...rest } = deps;
  const { world, errands, tracker } = parts;
  const fighting = (): boolean => fightHere(tracker.current, rest.signs, Date.now());
  // A blessing or an item's, cast in a fight, waits for the round to go off (`BlessRound`).
  const castGate = new BlessRound(rest.castGate ?? OPEN_CAST_GATE, rounds, fighting, {
    decided: session.decided
  });
  /*
   * The measured duration of this character's own cast, null before any
   * measurement (the shipped watchdog covers that). The one fact here that
   * is not the realm's, which is why it is still its own.
   */
  const source = new BlessingChoice(parts, { ...session, learnedDuration: measured });
  const blessings = new Blessings(automation.spells, automation.enabled, queue, {
    ...rest,
    castGate,
    learnedDuration: measured,
    sheetLists: (spell) => tracker.sheetLists(spell),
    askSheet: () => sheet.askSheetOverdue(),
    notice: session.notice,
    source
  });
  // The realm `AutoInvoke` reads: the choice's own, at the point of use.
  const invoke: InvokeSources = {
    itemsNamed: (names) => world?.itemsNamed(names) ?? {},
    spellById: (id) => world?.spellById(id) ?? null,
    spellNamed: (name) => world?.spellNamed(name) ?? null,
    handsOf: (name) => errands.gearHandsOf(name),
    slotOf: (name) => errands.gearSlotOf(name),
    selfDue: (state) => blessings.selfDue(state),
    charges,
    fightHere: fighting,
    swapGoes: (item) => castGate.swapGoes(item)
  };
  return {
    blessings,
    choice: source,
    // `undefined` keeps AutoInvoke's own clock, as Blessings' `now` is left to its default.
    invoke: new AutoInvoke(
      automation.spells,
      automation.enabled,
      queue,
      invoke,
      castGate,
      undefined,
      source,
      { decided: session.decided, notice: session.notice },
      rest.due
    )
  };
}

function fightAt(room: WorldRoom, cycle: SpotCycle | null): Fight {
  const lair = room.lair ?? '';
  const draw = parseLair(lair).max ?? 1;
  return { key: lairKey(lair), room, draw, cycle };
}

/** The spot's cycle where its estimate states every part of it. */
function cycleOf(spot: HuntingSpot): SpotCycle | null {
  const { estimate } = spot;
  const expPerHour = estimate.measured?.perHour ?? estimate.expPerHour;
  const { cycleSeconds, combatSeconds, restSeconds, waitSeconds } = estimate;
  if (
    expPerHour === null ||
    cycleSeconds === null ||
    combatSeconds === null ||
    restSeconds === null ||
    waitSeconds === null
  )
    return null;
  return {
    expPerHour,
    cycleSeconds,
    combatSeconds,
    restSeconds,
    waitSeconds,
    fights: Math.max(1, spot.walk.length)
  };
}

function sampleOf(state: CharacterState): Parameters<typeof watchMana>[1] {
  return {
    at: state.lastStatusAt ?? state.updatedAt ?? Date.now(),
    mana: state.vitals.mana,
    manaMax: state.vitals.manaMax,
    inCombat: state.inCombat,
    resting: state.vitals.resting,
    meditating: state.vitals.meditating
  };
}

/**
 * What comes back: the stated `MA Regen` on the standing tick, kai and mana
 * alike, else the rise measured standing. Meditating adds the base figure on
 * every rest tick (`CalcRestTick`, `GetBaseMARegen`) to the standing tick;
 * with no stated `MA Regen`, the standing rate is its floor. Both ticks are
 * the realm's, the server's over `speed`. Null while neither is known.
 */
function incomeOf(state: CharacterState, watch: ManaWatch, speed: number): ManaIncome | null {
  const stated = statedNow(state);
  const ticks = atSpeed(tuning().hunting, speed);
  const measured = measuredManaRate(watch, tuning().spells.manaRegenLeastSeconds);
  const standing = stated?.mana !== undefined ? stated.mana / ticks.passiveTickSeconds : measured;
  if (standing === null) return null;
  const meditating =
    stated?.meditating !== undefined && stated.mana !== undefined
      ? sittingPerSecond(stated.meditating, stated.mana, ticks)
      : standing;
  // Whole mana an hour, so a measurement refining by a fraction asks for no new choice.
  return {
    perHour: Math.round(standing * 3600),
    meditatingPerSecond: Math.round(meditating * 3600) / 3600
  };
}

/** What the choice reads of a run. */
function fightRunOf(survival: Survival): FightRun {
  return {
    survives: survival.survives,
    rounds: survival.rounds.value,
    lostMean: survival.lostMean,
    heals: survival.heals
  };
}
