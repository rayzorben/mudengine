/**
 * What going hunting (`AutoHunt`, todo 05) is handed: the survey, routes from
 * here, the walk to the spot as a route the player can see rather than a leg,
 * the lap it runs filed nowhere (through `Travel.startLoop`, so one movement
 * at a time and a light bought for its rooms), and where the rate it paid is
 * kept. Out of `SessionManager`'s constructor whole, as `trainPlanner.ts` is.
 */
import type { AutoCombat } from '../automation/AutoCombat';
import type { HuntPlanner } from '../automation/AutoHunt';
import type { LoopRunner } from '../automation/LoopRunner';
import type { Walker } from '../automation/Walker';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { roomAddress } from '../../shared/world';
import type { Belongings } from './Belongings';
import type { Errands } from './Errands';
import type { Travel } from './Travel';

/** The modules, read when the hunt asks: several are built after it. */
export interface HuntPlannerModules {
  tracker: Pick<CharacterTracker, 'current' | 'pendingMoves'>;
  errands: Pick<Errands, 'huntingGrounds' | 'planFromHere'>;
  combat: Pick<AutoCombat, 'huntFor'>;
  belongings: Pick<Belongings, 'rememberHuntRate'>;
  walker: Pick<Walker, 'start' | 'walking'>;
  loops: Pick<LoopRunner, 'progress' | 'retime' | 'expect' | 'reserveRun' | 'lapRun'>;
  travel: Pick<Travel, 'startLoop' | 'stoppedAtStart' | 'combatOffForRun' | 'combatOnAfterRun'>;
}

export interface HuntPlannerParts {
  modules(): HuntPlannerModules;
  /** Stops the lap and the leg it is walking. */
  stopLap(reason: string): void;
  /** Nothing else in the middle of something: `SessionManager.errandHeld`. */
  busy(): boolean;
}

export function huntPlanner(parts: HuntPlannerParts): HuntPlanner {
  const m = parts.modules;
  return {
    here: () => roomAddress(m().tracker.current.room),
    // The hunt walks to a spot, never to a ground behind a level gate, so those are not swept for.
    survey: (radius) => m().errands.huntingGrounds(radius, null, { gatedGrounds: false }),
    noteRate: (key, rate) => m().belongings.rememberHuntRate(key, rate),
    routeTo: (room) => m().errands.planFromHere(room),
    // A run is timed to the rounds with combat off for the way, as *Run it* is (todo 15).
    // Not asked: the hunt set off, so landing at the lair raises no arrival. A run's
    // start line is `AutoHunt`'s, said once the switch has answered.
    walk: (route, run) => {
      const { walker, tracker, travel } = m();
      const refused =
        walker.start(route, tracker.current, { asked: false, offRounds: run, startSaid: !run }) ??
        travel.stoppedAtStart();
      if (refused !== null) return refused;
      return { combatOff: run && travel.combatOffForRun() };
    },
    combatOnAfterRun: (arrived) => m().travel.combatOnAfterRun(arrived),
    runLoop: (loop) => {
      // Reserved before the start, which may be held: the lap is this run whenever it goes.
      const run = m().loops.reserveRun();
      const answer = m().travel.startLoop(loop, run);
      return 'refused' in answer ? { refused: answer.refused } : { run };
    },
    // The lap's **name**, so the hunt can tell its own from one the player
    // started while it was running. See `HuntPlanner.runningLoop`.
    runningLoop: () => {
      const { progress } = m().loops;
      return progress.status === 'running' ? (progress.name ?? null) : null;
    },
    loopRun: () => m().loops.lapRun,
    stopLoop: parts.stopLap,
    retimeLoop: (loop) => m().loops.retime(loop),
    moveInFlight: () => m().tracker.pendingMoves > 0,
    walking: () => m().walker.walking,
    busy: parts.busy,
    fightFor: (names) => m().combat.huntFor(names),
    expectLoop: (expected) => m().loops.expect(expected)
  };
}
