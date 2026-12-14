/**
 * A route the player asked for while a move was unanswered (the user,
 * 2026-12-10). The room on the books is then the one being left, so
 * `Walker.start` refuses a plan made from it (`refusalMoveInFlight`), and
 * while a route or a loop is walking a move is unanswered nearly all the
 * time. The press is kept here until the move is answered, then asked again
 * from the room it ended in (`Travel.walkPlan`), which plans the way from
 * there. Whatever was walking keeps walking until the new route starts.
 * Every ending is said. See `mudengine-automation` › parts/walking.md.
 */
import { t } from '../app/i18n';
import { MoveOwed } from '../automation/MoveOwed';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { WalkStart } from '../../shared/movement';
import type { Route } from '../../shared/world';

export interface PressOwedParts {
  moveInFlight(): boolean;
  /** The press again, from where the character now stands. */
  walk(route: Route, run: boolean): WalkStart;
  notice: NoticeSink;
}

interface Owed {
  readonly route: Route;
  readonly run: boolean;
  /** The room the route ends in, by name. */
  readonly destination: string;
}

export class PressOwed {
  private readonly owed: MoveOwed<Owed>;

  constructor(
    private readonly parts: PressOwedParts,
    now: () => number = () => Date.now()
  ) {
    this.owed = new MoveOwed(() => parts.moveInFlight(), now);
  }

  /** Keeps the press for the move's answer, said. A press already kept is let go for it, said. */
  keep(route: Route, run: boolean): void {
    this.letGo(t('session.walk.pressReplaced'));
    const destination = route.steps.at(-1)?.name ?? '';
    this.owed.keep({ route, run, destination });
    this.parts.notice(t('session.walk.pressKept', { destination }));
  }

  /** Put down without walking, said with `reason`. Nothing kept, nothing said. */
  letGo(reason: string): void {
    const owed = this.owed.take();
    if (owed !== null) this.notWalked(owed, reason);
  }

  /** Each state and each second: the press again once no move is unanswered. */
  settle(): void {
    const settled = this.owed.settle();
    switch (settled.kind) {
      case 'none':
      case 'waiting':
        return;
      case 'expired':
        this.notWalked(settled.kept, t('automation.walk.refusalMoveInFlight'));
        return;
      case 'answered':
        break;
      default: {
        const unhandled: never = settled;
        return unhandled;
      }
    }
    // Put down before the walk, which comes back through `Travel.walkForPlayer`.
    const owed = settled.kept;
    const answer = this.parts.walk(owed.route, owed.run);
    if ('started' in answer) return;
    this.notWalked(
      owed,
      'refused' in answer
        ? answer.refused
        : t('session.walk.pressAsksMore', { needList: answer.replanned.demands.join(', ') })
    );
  }

  private notWalked(owed: Owed, reason: string): void {
    this.parts.notice(t('session.walk.notResumed', { destination: owed.destination, reason }));
  }
}
