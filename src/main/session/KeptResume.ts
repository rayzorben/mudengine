/**
 * Play on a stopped route walks the steps the walk kept (`KeptWay`), with no
 * plan, while the character stands on them, nothing that decides a way
 * (`Errands.reachKey`) has moved since the stop and no more of them are
 * deadly (the user, 2026-12-07). A plan is a search of the realm on main's
 * thread, three of them a press where a keyed door is in reach: 3.2 to 3.5 s
 * a press on the hosted client, with every character's socket waiting behind
 * it. See `mudengine-automation` › parts/walking.md.
 */
import { t } from '../app/i18n';
import type { Walker } from '../automation/Walker';
import type { Traveller } from '../world/WorldGraph';
import type { RoomId, Route, WorldRoom } from '../../shared/world';

/** Why the kept steps are not walked and the way is planned from here. */
export type KeptRefusal = 'none' | 'left' | 'elsewhere' | 'moved' | 'deadlier';

/** The kept steps as a route, or why the way has to be planned. */
export type KeptAnswer = { kind: 'kept'; route: Route } | { kind: 'plan'; why: KeptRefusal };

export interface KeptResumeParts {
  readonly walker: Pick<Walker, 'keptRoute'>;
  /** What decides a way for the character as it stands (`Errands.reachKey`). */
  reachKey(): string;
  /** The room the character stands in; null while unplaced. */
  here(): RoomId | null;
  /** How many of these steps the character is expected to die running, as it stands (`deadlySteps`). */
  deadly(route: Route): number;
}

/** What a person's stop left: what decided the way, and how many kept steps were deadly then. */
interface Stopped {
  readonly under: string;
  readonly deadly: number;
}

export class KeptResume {
  /** Null where no walk of the player's was stopped by a person since the last ending. */
  private at: Stopped | null = null;

  constructor(private readonly parts: KeptResumeParts) {}

  /** A person stopped a walk the player asked for. */
  stopped(): void {
    const kept = this.parts.walker.keptRoute;
    this.at =
      kept === null ? null : { under: this.parts.reachKey(), deadly: this.parts.deadly(kept) };
  }

  /** Another walk ended: the steps kept are not a route a person stopped. */
  forget(): void {
    this.at = null;
  }

  /**
   * The kept steps as the route to `to` from the room stood in, or why it has
   * to be planned: no person's stop kept any, the character has left them,
   * they go elsewhere, a door, a key, a toll or a setting has moved since the
   * stop, or more of the steps are deadly now than were then (a lair's fight
   * the odds book has since run).
   */
  way(to: RoomId): KeptAnswer {
    const kept = this.parts.walker.keptRoute;
    const at = this.at;
    if (kept === null || at === null) return { kind: 'plan', why: 'none' };
    if (kept.steps[0]?.from !== this.parts.here()) return { kind: 'plan', why: 'left' };
    if (kept.steps.at(-1)?.to !== to) return { kind: 'plan', why: 'elsewhere' };
    if (this.parts.reachKey() !== at.under) return { kind: 'plan', why: 'moved' };
    if (this.parts.deadly(kept) > at.deadly) return { kind: 'plan', why: 'deadlier' };
    // The key question was the whole route's, asked when it was first walked (`KeyBuying`).
    const { keysAhead: _ahead, keysWeighed: _weighed, unlocks: _unlocks, ...route } = kept;
    return { kind: 'kept', route };
  }
}

/** What Play says it walks: the kept way, or a way planned and why. */
export function keptWords(answer: KeptAnswer): string {
  if (answer.kind === 'kept') return t('session.move.keptWay');
  switch (answer.why) {
    case 'none':
      return t('session.move.planNoneKept');
    case 'left':
      return t('session.move.planLeft');
    case 'elsewhere':
      return t('session.move.planElsewhere');
    case 'moved':
      return t('session.move.planMoved');
    case 'deadlier':
      return t('session.move.planDeadlier');
    default: {
      const unreachable: never = answer.why;
      return unreachable;
    }
  }
}

/**
 * How many of a route's steps enter a room the traveller is expected to die
 * running past (`Traveller.runDeath` at `deadlyRun`), as the router reads one.
 */
export function deadlySteps(
  route: Pick<Route, 'steps'>,
  traveller: Pick<Traveller, 'runDeath'>,
  roomAt: (room: RoomId) => WorldRoom | undefined,
  deadlyRun: number
): number {
  return route.steps.filter((step) => {
    const room = roomAt(step.to);
    const death = room === undefined ? null : (traveller.runDeath?.(room, step.from) ?? null);
    return death !== null && death >= deadlyRun;
  }).length;
}
