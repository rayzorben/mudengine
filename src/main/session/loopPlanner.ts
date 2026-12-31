/**
 * What the loop runner (`LoopRunner`) is handed: a leg to each stop from here,
 * the walk, where each stop is, and when this character last killed the boss at
 * each clocked stop (from the fight log, so a boss loop's clocks outlive a
 * restart), and the room next door to step out to while a boss is waited for.
 * A loop is walked by the walker, so every guard a walk has holds for a lap
 * too. Out of `SessionManager`'s constructor whole, as `huntPlanner.ts` is.
 * `mudengine-automation` › `parts/loops.md`.
 */
import { tuning } from '../app/tuning';
import type { AutoCombat } from '../automation/AutoCombat';
import type { LoopPlanner } from '../automation/LoopRunner';
import type { Recovery } from '../automation/Recovery';
import type { Walker } from '../automation/Walker';
import { wantsEmptyRoom } from '../automation/walk/RoomCommands';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { bossOf } from '../world/localMap';
import type { WorldGraph } from '../world/WorldGraph';
import { atSpeed } from '../../shared/hunting';
import type { KillsOf } from '../../shared/mapPiece';
import { roomAddress, type RoomId } from '../../shared/world';
import type { Errands } from './Errands';
import { LegReads, type LegReadsParts, type LegWorker } from './LegReads';
import { lapWalk, stopLeg } from './stopLeg';

export interface LoopPlannerParts {
  tracker: Pick<CharacterTracker, 'current'>;
  errands: Pick<Errands, 'findStop' | 'standsOnLeg' | 'stopRoom' | 'stepOutOf'> &
    LegReadsParts['errands'];
  /** Plans a leg that takes long off this thread; absent, every leg is planned here. */
  legWorker?: LegWorker;
  walker: Walker;
  recovery: Pick<Recovery, 'restInFlight'>;
  moveInFlight(): boolean;
  onTheGround(): boolean;
  world(): Pick<WorldGraph, 'byId' | 'residentEntities'> | null;
  /** This character's last kill of each monster by name; absent with no fight log. */
  kills?: KillsOf;
  /** What each monster here pays and takes, for a loop's `passBelow`. */
  combat: Pick<AutoCombat, 'fightFigures'>;
  /** The realm's speed, which every server clock is divided by (`atSpeed`). */
  realmSpeed(): number;
}

export function loopPlanner(parts: LoopPlannerParts): LoopPlanner {
  const { tracker, errands, walker } = parts;
  const kills = parts.kills;
  const legs = new LegReads({ errands, worker: parts.legWorker });
  const leg: LegReads['leg'] = (to, options, kind) => legs.leg(to, options, kind);
  return {
    routeTo: (stop, kind, avoided) => stopLeg({ tracker, errands, leg }, stop, kind, avoided),
    onLeg: (from, to) => errands.standsOnLeg(from, to),
    walk: (route, kind, whileFighting, offRounds) =>
      lapWalk(walker, tracker.current, route, kind, whileFighting, offRounds),
    // Quiet: the lap says why it holds, and hears the leg end through `onWalkEnded`.
    standStill: (reason) => walker.stop(reason, true),
    moveInFlight: parts.moveInFlight,
    // A rest this client asked for a millisecond ago. The lap waits a beat
    // rather than stepping into it — see `Recovery.restInFlight`, todo 14.
    restInFlight: () => parts.recovery.restInFlight,
    // Another walk is running this character: a `safe-haven` retreat, the only one while held.
    walking: () => walker.walking,
    here: (stop) => {
      const here = tracker.current.room;
      const found = errands.findStop(stop);
      if (typeof found === 'string') return false;
      return here.map === found.map && here.number === found.room;
    },
    /*
     * Where a stop is, for the map to mark the places the lap still owes. The
     * same resolution `routeTo` walks by, so the mark and the walk cannot
     * disagree about which of the thirteen Town Gates a stop means, and a name
     * the realm refuses to settle draws nothing.
     */
    roomOf: (stop) => errands.stopRoom(stop),
    // Where the character stands as the lap stops (`LoopRunner.stoppedIn`).
    hereNow: () => roomAddress(tracker.current.room),
    onTheGround: parts.onTheGround,
    passing: {
      figures: (state) => parts.combat.fightFigures(state),
      roundSeconds: () => atSpeed(tuning().hunting, parts.realmSpeed()).roundSeconds,
      clearsRoom: (state) => {
        const next = walker.remaining[0];
        return next !== undefined && next.from === roomAddress(state.room) && wantsEmptyRoom(next);
      }
    },
    // The room next door to step to and back from while the boss here is waited for (`BossKnock`).
    stepOut: (room) => {
      const world = parts.world();
      const camp = world?.byId(room);
      const boss = world === null || camp === undefined ? null : bossOf(world, camp);
      return boss === null ? null : errands.stepOutOf(room, boss.name);
    },
    ...(kills === undefined ? {} : { killedAt: (rooms) => killedAt(rooms, parts.world(), kills) })
  };
}

/** The boss living in each room, by the realm's name, and this character's last kill of it. */
async function killedAt(
  rooms: readonly (RoomId | null)[],
  world: Pick<WorldGraph, 'byId' | 'residentEntities'> | null,
  kills: KillsOf
): Promise<ReadonlyMap<number, number>> {
  if (world === null) return new Map();
  const bosses = rooms.map((id) => {
    const room = id === null ? undefined : world.byId(id);
    return room === undefined ? null : (bossOf(world, room)?.name ?? null);
  });
  const names = [...new Set(bosses.filter((name): name is string => name !== null))];
  if (names.length === 0) return new Map();
  const last = await kills(names);
  const found = new Map<number, number>();
  bosses.forEach((name, index) => {
    const at = name === null ? undefined : last.get(name);
    if (at !== undefined) found.set(index, at);
  });
  return found;
}
