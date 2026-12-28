/**
 * The two quest runs a session holds, a realm quest's plan (`QuestRunner`)
 * and a weekly quest's (`WeeklyRunner`), as one module: one at a time, one
 * progress and one Stop. The weekly quests' book (`WeeklyWatch`) is handed in,
 * and read by the run and the card. Out of
 * `SessionManager`'s constructor whole, as the other trips' planners are.
 */
import { t } from '../app/i18n';
import type { AutoCombat } from '../automation/AutoCombat';
import type { CommandQueue } from '../automation/CommandQueue';
import type { ItemErrand } from '../automation/ItemErrand';
import type { SessionModule } from '../automation/Module';
import { QuestRunner } from '../automation/QuestRunner';
import type { Remotes } from '../automation/Remotes';
import type { Supplies } from '../automation/Supplies';
import type { Wards } from '../automation/Wards';
import { WeeklyRunner, type PlannedWeekly } from '../automation/WeeklyRunner';
import type { LoopRunner } from '../automation/LoopRunner';
import type { Walker } from '../automation/Walker';
import type { BatchBlock } from '../parse/Classifier';
import type { SafetyDecision } from '../../shared/automation';
import type { HeldSwitchPort } from '../../shared/automationSwitches';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig, QuestsConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { Quest, QuestPlan, QuestRunProgress } from '../../shared/quests';
import type { WorldGraph } from '../world/WorldGraph';
import type { Errands } from './Errands';
import { legPlanner, stopErrandLeg, type LegModules } from './legPlanner';
import type { QuestWatch } from './QuestWatch';
import type { SessionSink } from './SessionSink';
import type { Travel } from './Travel';
import type { Vocabulary } from './Vocabulary';
import { NOTHING_SPENT, weeklyPlan } from './weeklyPlan';
import type { WeeklyWatch } from './WeeklyWatch';

/** The modules, read when a run asks: several are built after it. */
export interface QuestRunsModules extends LegModules {
  errands: LegModules['errands'] &
    Pick<
      Errands,
      'questRestock' | 'monsterPlaces' | 'huntingGrounds' | 'stepOutOf' | 'travellerNow'
    >;
  walker: LegModules['walker'] & Pick<Walker, 'stop'>;
  loops: LegModules['loops'] & Pick<LoopRunner, 'noteErrandOver'>;
  travel: Pick<Travel, 'escaping' | 'walkIsAsked' | 'startLoop' | 'endLap' | 'partyHolds'>;
  supplies: Pick<Supplies, 'fetch' | 'current' | 'abandon'>;
  itemErrand: Pick<ItemErrand, 'collect' | 'running' | 'abandon'>;
  combat: Pick<AutoCombat, 'alsoFight' | 'stopFighting'>;
  switches: Pick<HeldSwitchPort, 'on' | 'set'>;
  wards: Pick<Wards, 'lend'>;
  vocabulary: Pick<Vocabulary, 'lacks' | 'family'>;
  questWatch: Pick<QuestWatch, 'noteSaid' | 'watched'>;
  remotes: Remotes;
  world: WorldGraph | undefined;
}

export interface QuestRunsParts {
  automation: AutomationConfig;
  queue: CommandQueue;
  modules(): QuestRunsModules;
  reports: { notice: NoticeSink; decided(decision: SafetyDecision): void };
  sink: Pick<SessionSink, 'questRun'>;
  /** The weekly quests read off the wire, built with the character's record. */
  watch: WeeklyWatch;
}

export class QuestRuns implements SessionModule {
  /** The run started last, whose ending the card still says. */
  private latest: QuestRunner | WeeklyRunner;

  constructor(
    private readonly quest: QuestRunner,
    private readonly weekly: WeeklyRunner,
    readonly watch: WeeklyWatch,
    private readonly state: () => CharacterState,
    readonly weeklyPlan: (name: string) => PlannedWeekly,
    private readonly reports: QuestRunsParts['reports']
  ) {
    this.latest = quest;
  }

  get running(): boolean {
    return this.quest.running || this.weekly.running;
  }

  get progress(): QuestRunProgress {
    return this.latest.progress;
  }

  start(
    plan: QuestPlan,
    quest: Quest,
    state: CharacterState,
    members: readonly string[] | null
  ): string | null {
    if (this.weekly.running) return this.busy();
    return this.begun(this.quest, this.quest.start(plan, quest, state, members));
  }

  startWeekly(name: string, members: readonly string[] | null): string | null {
    if (this.quest.running) return this.busy();
    return this.begun(this.weekly, this.weekly.start(name, this.state(), members));
  }

  /** The other kind of run is under way: said, and in the activity record as each run's own refusals are. */
  private busy(): string {
    const why = t('automation.quests.refusalBusy');
    this.reports.notice(why, 'quest-run');
    this.reports.decided({
      ...{ at: Date.now(), action: 'quest', acted: false, refused: why },
      because: t('automation.quests.becausePressed')
    });
    return why;
  }

  /**
   * The loops as the character's record is told of them: a weekly quest's
   * hunt is written stopped, since the run that would end it is not carried
   * over a restart and the lap would go round for good.
   */
  carrying(loops: Pick<LoopRunner, 'place' | 'carry'>): Pick<LoopRunner, 'place' | 'carry'> {
    const hunting = (): boolean => this.weekly.onHunt;
    return {
      get place() {
        const lap = loops.place;
        return lap === null || !hunting()
          ? lap
          : { ...lap, running: false, reason: t('automation.weekly.lapNotCarried') };
      },
      carry: (lap) => loops.carry(lap)
    };
  }

  /** A run that began is the one the card reads; a refused press leaves the last ending up. */
  private begun(run: QuestRunner | WeeklyRunner, refused: string | null): string | null {
    if (refused === null) this.latest = run;
    return refused;
  }

  stop(reason: string): void {
    for (const run of [this.quest, this.weekly]) run.stop(reason);
  }

  abandon(reason: string): void {
    for (const run of [this.quest, this.weekly]) run.abandon(reason);
  }

  notePlayerMoved(): void {
    for (const run of [this.quest, this.weekly]) run.notePlayerMoved();
  }

  onCharacter(state: CharacterState): void {
    for (const run of [this.quest, this.weekly]) run.onCharacter(state);
  }

  onWalkEnded(arrived: boolean, reason: string | null, state: CharacterState): void {
    for (const run of [this.quest, this.weekly]) run.onWalkEnded(arrived, reason, state);
  }

  noteListing(answering: Parameters<QuestRunner['noteListing']>[0]): void {
    this.quest.noteListing(answering);
  }

  /** A command went out: an ask names the giver of what the server prints next. */
  noteSent(command: string): void {
    this.watch.noteSent(command);
  }

  /** One line, the listing it closed, and what the tracker read as dead on it. */
  observe(block: Block | null, batch: BatchBlock | undefined, deaths: readonly string[]): void {
    this.watch.observe(block, batch, deaths);
    if (block !== null) this.weekly.observe(block);
  }

  configure(config: QuestsConfig, enabled: boolean): void {
    for (const run of [this.quest, this.weekly]) run.configure(config, enabled);
  }

  reset(): void {
    for (const run of [this.quest, this.weekly]) run.reset();
  }
}

export function questRuns(parts: QuestRunsParts): QuestRuns {
  const { queue, reports, sink, watch } = parts;
  const { quests, enabled } = parts.automation;
  const m = parts.modules;
  const state = (): CharacterState => m().tracker.current;
  const events = { ...reports, progress: (at: QuestRunProgress) => sink.questRun?.(at) };
  /*
   * A run's legs are an errand's: quiet, held for health, not owed across a
   * lost connection. The realm quest's holds the lap as the errands do.
   */
  const leg = {
    ...legPlanner(m),
    stopWalking: (reason: string) => stopErrandLeg(m(), reason),
    busy: () => m().travel.escaping,
    fightFor: (mob: string) => m().combat.alsoFight(mob),
    stopFighting: (mob: string) => m().combat.stopFighting(mob),
    switches: {
      on: (name: Parameters<HeldSwitchPort['on']>[0]) => m().switches.on(name),
      set: (...change: Parameters<HeldSwitchPort['set']>) => m().switches.set(...change)
    }
  };
  const quest = new QuestRunner(
    quests,
    enabled,
    queue,
    {
      ...leg,
      // A listing once printed says the realm prints counters, unless the
      // realm has refused `abil` since (MajorBBS).
      printsCounters: () =>
        !m().vocabulary.lacks('abil') &&
        (m().vocabulary.family === 'greatermud' || state().abilities !== null),
      release: () => m().loops.noteErrandOver(),
      buy: (row) => m().supplies.fetch(row, state()),
      buying: () => m().supplies.current !== null,
      restock: (to, later) => m().errands.questRestock(to, later),
      hunt: (item) => m().itemErrand.collect([item], null, state()),
      hunting: () => m().itemErrand.running,
      abandonErrands: (reason) => {
        m().supplies.abandon(reason);
        m().itemErrand.abandon(reason);
      },
      warding: (on) => m().wards.lend(on),
      said: (command) => m().questWatch.noteSaid(command),
      watched: () => m().questWatch.watched,
      partyRemotes: () => m().remotes
    },
    events
  );
  const plan = (name: string, spent = NOTHING_SPENT): PlannedWeekly =>
    weeklyPlan(
      {
        world: () => m().world,
        errands: m().errands,
        here: leg.here,
        traveller: () => m().errands.travellerNow(state())
      },
      watch.book,
      name,
      spent
    );
  const weekly = new WeeklyRunner(
    quests,
    enabled,
    queue,
    {
      ...leg,
      partyHolds: () => m().travel.partyHolds(),
      laps: () => m().loops.progress.laps,
      runLoop: (loop) => {
        const answer = m().travel.startLoop(loop);
        return 'refused' in answer ? answer.refused : null;
      },
      stopLoop: (reason) => m().travel.endLap(reason),
      book: () => watch.book,
      plan,
      remotes: () => m().remotes
    },
    events
  );
  return new QuestRuns(quest, weekly, watch, state, plan, reports);
}
