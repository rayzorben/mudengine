/**
 * The level the way to a quest's next reward wants, which no script states:
 * the portal into the Dao Lord's plane is a room command gated on level 20,
 * and the crate MerchantCaptain sends you for lies past level 40 and 60 walls.
 * Walked by the navigation engine to each step up to the next that pays
 * (`ranksToPay`), planned as one batch on the route worker
 * (`world/reachLegs.ts`). See `mudengine-world` › `parts/quests.md` (todo 132).
 */
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { CharacterState } from '../../shared/character';
import {
  countersNow,
  questBars,
  questItemsTaken,
  questReading,
  ranksToPay,
  type Quest,
  type QuestMarks,
  type QuestReachAnswer,
  type QuestDoer,
  type QuestStep,
  type QuestWatched,
  type RankAhead
} from '../../shared/quests';
import { roomAddress, type RoomId } from '../../shared/world';
import { plainTraveller } from '../world/lapLegs';
import { purseOf } from '../world/navigation/purse';
import { levelsOnly, type PlanReach, type ReachBase } from '../world/reachLegs';
import type { Traveller } from '../world/WorldGraph';

/**
 * Where a step happens and where the realm's own scripts hand over what it
 * takes. A shop or a drop is left out: either stands in many rooms, and the
 * plan prices those (`WorldGraph.planStep`).
 */
export function stepRooms(step: QuestStep): RoomId[] {
  const rooms = new Set<RoomId>();
  if (step.room !== undefined) rooms.add(step.room as RoomId);
  const wanted = new Set([
    ...step.takes.map((item) => item.id),
    ...step.needs.flatMap((gate) => (gate.kind === 'carry' ? [gate.item] : []))
  ]);
  for (const source of step.sources ?? []) {
    if (!wanted.has(source.id)) continue;
    for (const handover of source.from ?? []) {
      if (handover.room !== undefined) rooms.add(handover.room as RoomId);
    }
  }
  return [...rooms];
}

/** One room still to route, and the quest step it is for. */
export interface ReachLeg {
  quest: number;
  rank: number;
  block: number;
  /** How many steps the rank has: one with no room routed leaves the rank unknown. */
  of: number;
  room: RoomId;
}

/** The legs to route for one quest's span, in rank order. */
export function reachLegs(quest: Quest, span: readonly RankAhead[]): ReachLeg[] {
  return span.flatMap(({ rank, acts }) =>
    acts.flatMap((step) =>
      stepRooms(step).map((room) => ({
        quest: quest.id,
        rank,
        block: step.block,
        of: acts.length,
        room
      }))
    )
  );
}

/** How a run of the reach goes: whether it still stands, and where a leg given up is told. */
export interface ReachPace {
  /** A later ask replaced this one, or the realm went. */
  superseded(): boolean;
  /** A leg whose planning ran out of time: its rank is unknown. */
  spent(leg: ReachLeg): void;
}

/**
 * Route every leg's room as one batch, and answer each quest's first rank
 * whose way wants more levels. A step wants every one of its rooms,
 * so its level is the highest they ask; steps sharing a rank are alternatives,
 * so a rank waits only where every one of them does, at the lowest. A leg that
 * runs out of time is not routed, so its rank is unknown.
 */
export async function reachAll(
  plan: PlanReach,
  legs: readonly ReachLeg[],
  base: ReachBase,
  pace: ReachPace
): Promise<QuestReachAnswer | null> {
  // A turn first, so a burst of asks (a window opening) plans only the last.
  await nextTurn();
  if (pace.superseded()) return null;
  const rooms = [...new Set(legs.map((leg) => leg.room))];
  const levels = rooms.length === 0 ? [] : await plan(base, rooms, pace.superseded);
  if (pace.superseded()) return null;
  const openings = new Map(rooms.map((room, index) => [room, levels[index] ?? 'spent']));
  // Keyed by block and rank: the blue and red books are one block at two ranks.
  const steps = new Map<string, { quest: number; rank: number; of: number; level: number }>();
  // A step wants every one of its rooms, so one room given up leaves it unknown.
  const unknown = new Set<string>();
  for (const leg of legs) {
    const key = `${leg.block}/${leg.rank}`;
    const opened = openings.get(leg.room) ?? 'spent';
    if (opened === 'spent') {
      pace.spent(leg);
      unknown.add(key);
      continue;
    }
    const level = opened ?? 0;
    const held = steps.get(key);
    if (held === undefined) steps.set(key, { ...leg, level });
    else held.level = Math.max(held.level, level);
  }
  for (const key of unknown) steps.delete(key);
  const ranks = new Map<
    string,
    { quest: number; rank: number; of: number; routed: number; level: number }
  >();
  for (const step of steps.values()) {
    const key = `${step.quest}/${step.rank}`;
    const held = ranks.get(key);
    if (held === undefined) ranks.set(key, { ...step, routed: 1 });
    else {
      held.level = Math.min(held.level, step.level);
      held.routed += 1;
    }
  }
  const answer: QuestReachAnswer = {};
  for (const { quest, rank, of, routed, level } of ranks.values()) {
    // An alternative with no room to route to is unknown, and unknown never waits.
    if (level === 0 || routed < of) continue;
    const known = answer[quest];
    if (known === undefined || rank < known.rank) answer[quest] = { rank, level };
  }
  return answer;
}

/** What the reach reads: the realm, the character, what was watched, and how it travels. */
export interface QuestReachParts {
  world(): { quests(): readonly Quest[] } | undefined;
  state(): CharacterState;
  watched(): QuestWatched;
  traveller(state: CharacterState): Traveller;
  /** The health a room command's one-off hit is a share of (`Errands.healthNow`). */
  health(state: CharacterState): number | null;
  /** Where the steps it gave up on are recorded; never the console (user, 2026-11-30). */
  decided(decision: SafetyDecision): void;
  /** What decides whether a route reaches a room, as one string (`Errands.reachKey`). */
  reachKey(state: CharacterState): string;
}

/** The safety trace's word for a step's level left unknown. */
const ACTION = 'quest level';

/** The last answer, and what it was worked out from. */
interface KeptReach {
  readonly world: object;
  readonly tuning: object;
  readonly key: string;
  readonly answer: QuestReachAnswer;
}

/**
 * The quest book's ask: for each quest the script leaves open, the first rank
 * up to the next reward whose way wants more levels. A later ask supersedes an
 * earlier one, as `Errands.questPlan`'s does, and the earlier one answers with
 * the later one's walls: two windows on one character must not wipe each
 * other's. Null where the realm is not loaded or the character cannot be
 * placed, which the card reads as unknown.
 */
export class QuestReach {
  private asked = 0;
  private latest: Promise<QuestReachAnswer | null> = Promise.resolve(null);
  /**
   * Asked again with nothing it reads changed, the answer is the same: a
   * reconnect re-reads the counters and the card asks again, and each run
   * routed every leg afresh (2026-10-29 UTC).
   */
  private kept: KeptReach | null = null;
  /** The quests last recorded as given up, so the card asking again records them once. */
  private gaveUp: string | null = null;

  constructor(private readonly parts: QuestReachParts) {}

  /** The quests a leg was given up for, recorded when they change; none clears it. */
  private record(spent: readonly string[]): void {
    const quests = spent.join(', ');
    if (quests === (this.gaveUp ?? '')) return;
    this.gaveUp = quests === '' ? null : quests;
    if (quests === '') return;
    this.parts.decided({
      at: Date.now(),
      action: ACTION,
      because: t('automation.quests.reachBecause'),
      acted: false,
      refused: t('automation.quests.reachSpent', {
        quests,
        seconds: tuning().world.questReachLegMs / 1000
      })
    });
  }

  /** `plan` routes the rooms: on the route worker, from the composition root. */
  ask(marks: QuestMarks, plan: PlanReach): Promise<QuestReachAnswer | null> {
    const asking = this.answer(marks, plan);
    this.latest = asking;
    return asking;
  }

  private async answer(marks: QuestMarks, plan: PlanReach): Promise<QuestReachAnswer | null> {
    const world = this.parts.world();
    if (world === undefined) return null;
    const state = this.parts.state();
    const from = roomAddress(state.room);
    if (from === null) return null;
    this.asked += 1;
    const asked = this.asked;
    const watched = this.parts.watched();
    const counters = countersNow(state.abilities ?? null, watched);
    const quests = world.quests();
    const taken = questItemsTaken(quests);
    const who: QuestDoer = {
      className: state.className,
      race: state.race,
      level: state.progress.level ?? null,
      counters
    };
    const legs = quests.flatMap((quest) => {
      const standing = questReading(quest.id, counters, watched, marks[quest.id] ?? null);
      // A quest the next step shuts already says why; routing it adds nothing.
      if (questBars(quest, who, standing).length > 0) return [];
      return reachLegs(quest, ranksToPay(quest, standing, who.className, taken));
    });
    const key = JSON.stringify([from, legs, this.parts.reachKey(state)]);
    const now = tuning();
    const kept = this.kept;
    if (kept !== null && kept.world === world && kept.tuning === now && kept.key === key) {
      return kept.answer;
    }
    const spent = new Set<string>();
    const base: ReachBase = {
      from,
      traveller: plainTraveller(levelsOnly(this.parts.traveller(state))),
      health: this.parts.health(state),
      purse: purseOf(state)
    };
    const answer = await reachAll(plan, legs, base, {
      // A later ask, or the realm put down or changed under the run.
      superseded: () => asked !== this.asked || this.parts.world() !== world,
      spent: (leg) =>
        spent.add(quests.find((quest) => quest.id === leg.quest)?.name ?? `${leg.quest}`)
    });
    if (answer !== null) {
      // Only a run that finished: a superseded one holds part of the list, or none.
      this.record([...spent]);
      // An answer with a leg given up is asked again: the thread may only have been busy.
      if (spent.size === 0) this.kept = { world, tuning: now, key, answer };
      return answer;
    }
    // Superseded: the later ask's walls. The realm gone: nothing is known.
    return asked !== this.asked ? this.latest : null;
  }
}
