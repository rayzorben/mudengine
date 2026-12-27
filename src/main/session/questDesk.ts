/**
 * What the Quests card asks of a session: the order a step's items are best
 * fetched in, the plan to reach a step, and that plan run and stopped
 * (`QuestRunner`). Out of `SessionManager` beside `gearDesk`, so a card's
 * questions reach their units without passing through the session's own face.
 */
import { t } from '../app/i18n';
import type { QuestRunner } from '../automation/QuestRunner';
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
import type { Errands } from './Errands';
import type { WorldGraph } from '../world/WorldGraph';
import { QuestReach } from './questReach';

export interface QuestDeskParts {
  world(): Pick<WorldGraph, 'quests'> | undefined;
  errands: Pick<Errands, 'questErrand' | 'questPlan' | 'travellerNow' | 'healthNow' | 'reachKey'>;
  runner: Pick<QuestRunner, 'start' | 'stop' | 'progress'>;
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
  /** The card's *Stop*: the run and whatever it started, put down out loud. */
  stop(): void;
  /** How the run is going, for a window that has just attached. */
  readonly progress: QuestRunProgress;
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
      return parts.runner.start(plan, quest, parts.state(), party);
    },
    stop: () => parts.runner.stop(t('automation.quests.whyStopped')),
    get progress() {
      return parts.runner.progress;
    }
  };
}
