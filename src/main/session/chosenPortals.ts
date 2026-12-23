/**
 * A replan of a walk the player chose keeps off the portals that walk went
 * round (issue 26). Drizzt took the way round the vortex to Black Fortress;
 * a lever in Guard Room 7/152 sent the walk aside, and the way on from there
 * was planned again by the vortex at 3/784 the player had walked round. The
 * plan is asked again with those phrases shut (`Traveller.unsaid`), and where
 * nothing arrives without them the walk stops and says so. See
 * `mudengine-automation` › `parts/walking.md`.
 */
import { t } from '../app/i18n';
import type { DecisionKind } from '../../shared/decisionSettings';
import type { Route, RouteStep } from '../../shared/world';

/** Of `phrases`, those a route saying only `said` went round. */
export function portalsWentRound(
  said: ReadonlySet<string>,
  phrases: ReadonlySet<string>
): Set<string> {
  return new Set([...phrases].filter((one) => !said.has(one)));
}

export interface ChosenPortalsParts {
  /** Of these portal phrases, the ones the chosen route went round (`portalsWentRound`). */
  wentRound(phrases: ReadonlySet<string>): Set<string>;
  /** The room portals `steps` say, this realm's towns left out (`portalPhrasesOf`). */
  portalsOf(steps: readonly RouteStep[]): Set<string>;
  /** The same plan with these phrases shut. */
  planWithout(unsaid: ReadonlySet<string>): Route | string;
  notice(message: string, decision: DecisionKind): void;
}

/** `plan`, or the way that says no portal the chosen walk went round, or why there is none. */
export function keepToChosenPortals(
  plan: Route | string,
  parts: ChosenPortalsParts
): Route | string {
  if (typeof plan === 'string') return plan;
  const unsaid = parts.wentRound(parts.portalsOf(plan.steps));
  if (unsaid.size === 0) return plan;
  const phrase = [...unsaid].join('", "');
  const round = parts.planWithout(unsaid);
  if (typeof round === 'string' || round.blocked) {
    const reason =
      typeof round === 'string' ? round : (round.reason ?? t('automation.walk.refusalNoRoute'));
    return t('session.walk.chosenPortalNoWay', { phrase, reason });
  }
  parts.notice(t('session.walk.chosenPortalRound', { phrase }), 'walk-chosen-portal');
  return round;
}
