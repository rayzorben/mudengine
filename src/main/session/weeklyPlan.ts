/**
 * The steps a weekly quest still needs, in order: the giver asked, the people
 * its tasks name in the shortest walk round them (`tour`), its named monsters
 * where the realm places them, then the kills any monster counts for on the
 * hunting survey's grounds, and back to the giver. Planned again from where
 * the character stands after each one, so nothing here is kept.
 * `mudengine-world` › `parts/quests.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { huntLoop, type HuntingAdvice, type HuntingSpot } from '../../shared/hunting';
import {
  offerNamed,
  weeklyNamed,
  weeklyOwed,
  type WeeklyBook,
  type WeeklyStep,
  type WeeklyTask
} from '../../shared/weeklies';
import { mobKey, roomId, type RoomId } from '../../shared/world';
import {
  WEEKLY_START,
  type PlannedWeekly,
  type PlannedWeeklyStep,
  type WeeklySpent
} from '../automation/WeeklyRunner';
import { tour, type TourAnswer, type TourWorld } from '../world/navigation/tour';
import type { WorldGraph } from '../world/WorldGraph';
import type { Errands } from './Errands';

export const NOTHING_SPENT: WeeklySpent = { grounds: new Set(), tasks: new Map(), told: null };

export interface WeeklyPlanParts {
  world(): (Pick<WorldGraph, 'mob' | 'mobPlaces' | 'byId'> & TourWorld) | undefined;
  errands: Pick<Errands, 'monsterPlaces' | 'huntingGrounds' | 'stepOutOf'>;
  here(): RoomId | null;
  traveller(): ReturnType<Errands['travellerNow']>;
}

const NONE: PlannedWeekly = { steps: [], left: [], refusal: null, pending: false };

export function weeklyPlan(
  parts: WeeklyPlanParts,
  book: WeeklyBook,
  name: string,
  spent: WeeklySpent = NOTHING_SPENT
): PlannedWeekly {
  const refused = (refusal: string): PlannedWeekly => ({ ...NONE, refusal });
  const world = parts.world();
  const here = parts.here();
  if (world === undefined) return refused(t('automation.weekly.refusalNoWorld'));
  if (here === null) return refused(t('automation.quests.refusalUnplaced'));
  const quest = weeklyNamed(book, name);
  const offer = offerNamed(book, name);
  if (quest?.claimed === true) return refused(t('automation.weekly.refusalClaimed'));
  if (quest === undefined && offer?.starts != null) {
    return refused(t('automation.weekly.refusalNotYet', { day: offer.starts }));
  }
  const giver = quest?.giver ?? offer?.giver ?? null;
  if (giver === null) return refused(t('automation.weekly.refusalNoGiver', { quest: name }));
  const door = roomsOf(world, giver);
  if (door.length === 0) return refused(t('automation.weekly.whyUnplaced', { who: giver }));
  const about = quest?.about ?? offer?.about ?? null;

  const traveller = parts.traveller();
  const walk = (things: readonly (readonly RoomId[])[], end: RoomId | null): TourAnswer | null => {
    const { errandItems: exact, errandPlaces: places } = tuning().world;
    return tour(world, here, { things, places, exact, end, by: 'cost' }, traveller);
  };
  const placeOf = (room: RoomId): WeeklyStep['at'] => ({
    room,
    place: world.byId(room)?.name ?? room
  });
  const atGiver = (kind: 'start' | 'claim', moves: number | null): PlannedWeeklyStep => ({
    ...{ kind, who: giver, about, mobs: [], task: null, moves },
    at: placeOf(door[0]!)
  });
  /** The giver as the only stop from here. */
  const toGiver = (kind: 'start' | 'claim'): PlannedWeekly => {
    const stop = walk([door], null)?.stops[0];
    if (stop === undefined) return refused(t('automation.weekly.whyNoWay', { who: giver }));
    return { ...NONE, steps: [{ ...atGiver(kind, stop.moves), at: placeOf(stop.room) }] };
  };
  // Nothing says what a quest asks for until its giver has listed it.
  if (quest === undefined || quest.tasks.length === 0) return toGiver('start');
  const owed = weeklyOwed(quest);
  // Members taken along may not have it yet. With nothing owed the ask is the claim, and they hear that.
  const { told } = spent;
  if (told !== null && owed.length > 0 && !told.has(WEEKLY_START)) return toGiver('start');
  const again =
    told === null || owed.length === 0
      ? []
      : quest.tasks.filter((task) => task.done && task.act.kind === 'ask' && !told.has(task.text));
  const plan: PlannedWeekly = { steps: [], left: [], refusal: null, pending: false };
  const leave = (task: WeeklyTask, why: string): void =>
    void plan.left.push({ task: task.text, why });
  const doable = [...again, ...owed].filter((task) => {
    const why = spent.tasks.get(task.text);
    if (why !== undefined) leave(task, why);
    return why === undefined;
  });

  const asks: Array<{ task: WeeklyTask; who: string; about: string; rooms: RoomId[] }> = [];
  const hunts: PlannedWeeklyStep[] = [];
  const open: WeeklyTask[] = [];
  for (const task of doable) {
    const { act } = task;
    switch (act.kind) {
      case 'ask': {
        const rooms = roomsOf(world, act.who);
        if (rooms.length === 0) leave(task, t('automation.weekly.whyUnplaced', { who: act.who }));
        else asks.push({ task, who: act.who, about: act.about, rooms });
        break;
      }
      case 'kill': {
        const hunt = huntFor(parts, quest.name, task, act.mobs);
        if (typeof hunt === 'string') leave(task, hunt);
        else hunts.push(hunt);
        break;
      }
      case 'different':
      case 'any':
        open.push(task);
        break;
      case 'other':
        leave(task, t('automation.weekly.whyUnread'));
        break;
      default:
        act satisfies never;
    }
  }

  const back = hunts.length + open.length === 0 ? door[0]! : null;
  const order = walk(
    asks.map(({ rooms }) => rooms),
    back
  );
  const reached = new Set(order?.stops.map(({ thing }) => thing));
  asks.forEach((ask, index) => {
    if (!reached.has(index)) leave(ask.task, t('automation.weekly.whyNoWay', { who: ask.who }));
  });
  for (const stop of order?.stops ?? []) {
    const ask = asks[stop.thing]!;
    plan.steps.push({
      ...{ kind: 'ask', who: ask.who, about: ask.about, mobs: [], task: ask.task.text },
      ...{ at: placeOf(stop.room), moves: stop.moves }
    });
  }
  hunts.sort((a, b) => (a.moves ?? Infinity) - (b.moves ?? Infinity));
  plan.steps.push(...hunts);
  if (open.length > 0) {
    const advice = parts.errands.huntingGrounds(null, null, { gatedGrounds: false, beneath: true });
    plan.pending = advice.pending;
    // A kind of monster killed for one is a kill for the other, so the harder goes first.
    for (const task of open.sort((a) => (a.act.kind === 'different' ? -1 : 1))) {
      const found = groundFor(advice, task, quest.killed, spent.grounds);
      if (typeof found === 'string') leave(task, found);
      else plan.steps.push(found);
    }
  }
  if (plan.left.length > 0) return plan;
  if (plan.steps.length === 0) return toGiver('claim');
  return { ...plan, steps: [...plan.steps, atGiver('claim', order?.home ?? null)] };
}

/** Every room the realm puts somebody in. */
function roomsOf(world: Pick<WorldGraph, 'mob' | 'mobPlaces'>, who: string): RoomId[] {
  const mob = world.mob(who);
  if (mob === undefined) return [];
  return (world.mobPlaces(mob, Infinity, Infinity)?.spawns ?? []).flatMap((spawn) =>
    spawn.rooms.map((at) => roomId(at.map, at.room))
  );
}

/** The hunt for a task's named monsters, or why there is none. */
function huntFor(
  parts: WeeklyPlanParts,
  quest: string,
  task: WeeklyTask,
  mobs: readonly string[]
): PlannedWeeklyStep | string {
  const who = mobs.join(', ');
  const places = parts.errands.monsterPlaces(mobs);
  const first = places?.lairs[0];
  if (places === null || first === undefined) {
    return places?.droppers.some(({ placed }) => placed > 0) === true
      ? t('automation.weekly.whyNoWay', { who })
      : t('automation.weekly.whyUnplaced', { who });
  }
  const stops = places.lairs.map((lair) => ({ room: `${lair.name} ${lair.id}` }));
  // A room's own resident comes back only as somebody walks in (`stepOut.ts`).
  const out = places.lairs.length === 1 ? parts.errands.stepOutOf(first.id, first.mob) : null;
  if (out !== null) stops.push({ room: `${out.name} ${out.id}` });
  return {
    ...{ kind: 'hunt', who: null, about: null, mobs: [...mobs], task: task.text },
    ...{ at: { room: first.id, place: first.name }, moves: first.steps },
    hunt: {
      loop: { name: t('automation.weekly.loopName', { quest }), stops },
      key: task.text,
      fights: [...mobs]
    }
  };
}

/**
 * The survey's ground that finishes an open task soonest: the walk there and
 * its lairs cleared at the rate the simulator gives, for as many kills as are
 * left, or as many kinds not killed yet as it holds. Why there is none, else.
 */
function groundFor(
  advice: HuntingAdvice,
  task: WeeklyTask,
  killed: readonly string[],
  spent: ReadonlySet<string>
): PlannedWeeklyStep | string {
  if (advice.pending) return t('automation.weekly.whyPending');
  if (advice.refusal !== null) return advice.refusal;
  const had = new Set(killed.map(mobKey));
  const wanted = Math.max(1, task.want - task.have);
  let best: { spot: HuntingSpot; kinds: string[]; seconds: number } | null = null;
  for (const spot of [...advice.spots, ...advice.unmeasured]) {
    const each = spot.estimate.cycleSeconds;
    const start = spot.walk[0];
    if (spent.has(spot.key) || each === null || start === undefined) continue;
    const kinds = spot.mobs.map(({ name }) => name).filter((name) => !had.has(mobKey(name)));
    if (task.act.kind === 'different' && kinds.length === 0) continue;
    // What one trip to it is worth: a ground short of the kinds wanted needs another after it.
    const worth = task.act.kind === 'different' ? Math.min(kinds.length, wanted) / wanted : 1;
    const seconds = (start.steps * tuning().hunting.stepMs) / 1000 + wanted * each;
    if (best === null || seconds / worth < best.seconds) {
      best = { spot, kinds, seconds: seconds / worth };
    }
  }
  if (best === null) return t('automation.weekly.whyNoGround');
  const { spot, kinds } = best;
  const start = spot.walk[0]!;
  return {
    ...{ kind: 'hunt', who: null, about: null, task: task.text },
    mobs: task.act.kind === 'different' ? kinds : [],
    ...{ at: { room: start.id, place: start.name }, moves: start.steps },
    hunt: {
      loop: spot.loop ?? huntLoop(spot, t),
      key: spot.key,
      fights: spot.mobs.map(({ name }) => name)
    }
  };
}
