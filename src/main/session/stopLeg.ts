/**
 * A loop stop's leg from where the character stands, for `LoopRunner`'s
 * planner: unplaced is said, a stop the realm cannot settle is said, and the
 * leg carries the way off a stopper's rooms so a refused one can be traced
 * (todo 20261105-1440-01). It goes round the loop's avoided rooms where
 * another way exists (`Traveller.avoided`, issue 11). `mudengine-automation` › `parts/loops.md`.
 */
import { t } from '../app/i18n';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { WalkKind } from '../../shared/walk';
import { roomAddress, roomId, type RoomId, type Route } from '../../shared/world';
import type { CharacterState } from '../../shared/character';
import type { Walker } from '../automation/Walker';
import type { Errands, PlanOptions } from './Errands';

export interface StopLegParts<Leg> {
  tracker: Pick<CharacterTracker, 'current'>;
  errands: Pick<Errands, 'findStop'>;
  /** Plans the leg from here (`LegReads`). */
  leg(to: RoomId, options: PlanOptions, kind: WalkKind): Leg;
}

export function stopLeg<Leg>(
  parts: StopLegParts<Leg>,
  stop: { name: string; at: { map: number; room: number } | null },
  kind: WalkKind,
  avoided: ReadonlySet<RoomId> = new Set()
): Leg | string {
  if (roomAddress(parts.tracker.current.room) === null) return t('session.loop.unknownRoom');
  const found = parts.errands.findStop(stop);
  if (typeof found === 'string') return found;
  return parts.leg(
    roomId(found.map, found.room),
    { withoutStopper: true, ...(avoided.size > 0 ? { avoided } : {}) },
    kind
  );
}

/**
 * Hands a lap's leg to the walker with the options a lap walks under.
 *
 * Quietly: a leg is one or two steps between stops the player chose,
 * two a minute, so `Walking 1 step to …` and `Arrived at …` said
 * nothing the Loop card was not showing. What the loop decides (a stop
 * skipped and why, a hold for health, the loop ending) is still said.
 * The walker's card is unaffected: `quiet` is about the console only.
 *
 * `holdWhenHurt: false` because the loop already decides this: it
 * holds its lap off `restBelow`/`restTo` and reports it as a `health`
 * hold. Deciding it in the walker too is two halves of one gate in two
 * files, and `npm run smoke` caught it: its fixture runs a lap at
 * 98/400, and the leg was held here so the lap never took a step.
 *
 * `resumeAfterFight: false` is the same sentence about the other hold.
 * A fight is what the loop is *for*, and it is the loop that waits it
 * out: reading `ended` to know the leg is over, then planning the next
 * one from wherever the fight left the character. A leg that held
 * instead would never call `ended`, and the lap would stand in the room
 * it won and never take another step.
 */
export function lapWalk(
  walker: Pick<Walker, 'start'>,
  state: CharacterState,
  route: Route,
  kind: WalkKind,
  whileFighting: boolean,
  offRounds: boolean
): string | null {
  return walker.start(route, state, {
    quiet: true,
    asked: false,
    holdWhenHurt: false,
    resumeAfterFight: false,
    /*
     * And a leg is never started mid-fight. This is the refusal a
     * route the *player* asked for no longer gets: nobody chose to
     * leave the room, automation did, and can wait. `LoopRunner.advance`
     * reads the refusal by name to tell a lost race with the wire from
     * a stop that cannot be reached. Captured live 2026-09-01: a lap
     * started among two swinging monsters, sent its opening `n` and
     * walked out over its coins. Not where nothing fights (2026-11-26).
     */
    whileFighting,
    // A run to the loop times its steps to the rounds, as *Run it* does.
    offRounds,
    // Planned again from wherever the character is when it is back, as after a fight.
    resumeAfterLoss: false,
    // And as the loop planned it, however the walker comes to re-plan it.
    kind
  });
}
