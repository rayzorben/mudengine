/**
 * What the Quests card asks of a session: the order a step's items are best
 * fetched in, the plan to reach a step, and that plan run and stopped
 * (`QuestRunner`). Out of `SessionManager` beside `gearDesk`, so a card's
 * questions reach their units without passing through the session's own face.
 */
import { t } from '../app/i18n';
import type { SafetyDecision } from '../../shared/automation';
import type { CharacterState } from '../../shared/character';
import type {
  QuestErrand,
  QuestMarks,
  QuestPlan,
  QuestReachAnswer,
  QuestRunProgress,
  QuestWatched,
  StepRef
} from '../../shared/quests';
import { stepAt } from '../../shared/quests';
import type { PlanReach } from '../world/reachLegs';
import type { WeeklyBook, WeeklyPlan } from '../../shared/weeklies';
import type { Errands } from './Errands';
import type { WorldGraph } from '../world/WorldGraph';
import { QuestReach } from './questReach';
import type { QuestRuns } from './questRuns';

export interface QuestDeskParts {
  world(): Pick<WorldGraph, 'quests'> | undefined;
  errands: Pick<Errands, 'questErrand' | 'questPlan' | 'travellerNow' | 'healthNow' | 'reachKey'>;
  runs: Pick<QuestRuns, 'start' | 'startWeekly' | 'stop' | 'progress' | 'watch' | 'weeklyPlan'>;
  state(): CharacterState;
  watched(): QuestWatched;
  decided(decision: SafetyDecision): void;
}

export interface QuestDesk {
  /** The order one quest step's items are best fetched in. See `Errands.questErrand`. */
  errand(step: StepRef): QuestErrand | null;
  /**
   * Per quest the next step leaves open, the first rank up to the next reward
   * whose way wants more levels (todo 132), its rooms routed by `plan`. See
   * `QuestReach`.
   */
  reach(marks: QuestMarks, plan: PlanReach): Promise<QuestReachAnswer | null>;
  /** The plan to reach one step of a quest from here. See `Errands.questPlan`. */
  plan(step: StepRef, marked: number | null): Promise<QuestPlan | null>;
  /**
   * Run the plan to one step (todo 102): the card's *Run it*. The plan is
   * drawn afresh here rather than taken from the card, for the reason
   * `walkPlan` redraws a route: it is true from the room it was drawn in, and
   * the press may come a minute later. `party` is the members taken along
   * (`QuestParty`), null where the window sent names that are not. The
   * refusal, or null once under way.
   */
  run(
    step: StepRef,
    marked: number | null,
    party: readonly string[] | null
  ): Promise<string | null>;
  /** The steps the weekly quest of this name still needs from here. See `weeklyPlan`. */
  weeklyPlan(name: string): WeeklyPlan;
  /** Run them (`WeeklyRunner`). The refusal, or null once under way. */
  runWeekly(name: string, party: readonly string[] | null): string | null;
  /** The card's *Stop*: the run and whatever it started, put down out loud. */
  stop(): void;
  /** How the run is going, for a window that has just attached. */
  readonly progress: QuestRunProgress;
  /** The Adventurer's Board and this character's weekly quests. */
  readonly weeklies: WeeklyBook;
}

export function questDesk(parts: QuestDeskParts): QuestDesk {
  const reach = new QuestReach({
    world: parts.world,
    state: parts.state,
    watched: parts.watched,
    traveller: (state) => parts.errands.travellerNow(state),
    health: (state) => parts.errands.healthNow(state, false),
    decided: parts.decided,
    reachKey: (state) => parts.errands.reachKey(state)
  });
  return {
    errand: (step) => parts.errands.questErrand(step),
    reach: (marks, plan) => reach.ask(marks, plan),
    plan: (step, marked) => parts.errands.questPlan(step, marked),
    run: async (step, marked, party) => {
      const quest = parts
        .world()
        ?.quests()
        .find((each) => stepAt(each, step) !== undefined);
      if (quest === undefined) {
        return t('automation.quests.refusalUnknownStep', { block: step.block });
      }
      const plan = await parts.errands.questPlan(step, marked, party?.length ?? 0);
      if (plan === null) return t('automation.quests.refusalNoPlan');
      return parts.runs.start(plan, quest, parts.state(), party);
    },
    weeklyPlan: (name) => {
      const plan = parts.runs.weeklyPlan(name);
      // A hunt's loop stays in main: the card draws where it is and what for.
      const steps = plan.steps.map(({ hunt: _hunt, ...step }) => step);
      return { steps, left: plan.left, refusal: plan.refusal };
    },
    runWeekly: (name, party) => parts.runs.startWeekly(name, party),
    stop: () => parts.runs.stop(t('automation.quests.whyStopped')),
    get progress() {
      return parts.runs.progress;
    },
    get weeklies() {
      return parts.runs.watch.book;
    }
  };
}
