/**
 * What the session reads for a stopped lap's next try (`LoopRetry`, todo
 * 20261105-1440-02): what holds the try, and what the leg to the lap's stop
 * wants fetched before it is walked. The fetch is the items of the way the
 * refused leg offers (`Route.unlocks`), each where the navigation engine's
 * plan gets it, and only what the plan buys or is handed for a phrase. An
 * item the plan kills for is left to the player, since a planned fight is
 * fought on any odds and nobody chose this one; so is an item the plan names
 * no source for, which the item errand would hunt as a lap of its own.
 * `mudengine-automation` › `parts/loops.md`.
 */
import { t } from '../app/i18n';
import type { Wanted } from '../automation/ItemErrand';
import { itemsWanted, type Route, type WantedItem } from '../../shared/world';

/** What a try waits on, as the session stands. */
export interface RetryFacts {
  inRealm: boolean;
  automationOn: boolean;
  /** The client knows which room the character is in. */
  placed: boolean;
  fighting: boolean;
  /** A walk is under way, or a move is unanswered. */
  moving: boolean;
  /** Running from a fight, or about to. */
  running: boolean;
  /** A trip to a shop, a bank or a trainer has the character, or a death is undecided. */
  onTrip: boolean;
  partyHolds: boolean;
}

/**
 * Why a try cannot go now, the first that holds, or null. Resting is not
 * asked: a character that sat down stays `(Resting)` until it moves, and the
 * lap waits for health and mana itself once it is walked on.
 */
export function retryHeld(facts: RetryFacts): string | null {
  if (!facts.inRealm) return t('automation.loopRetry.heldOutOfRealm');
  if (!facts.automationOn) return t('automation.loopRetry.heldSwitchedOff');
  if (!facts.placed) return t('automation.loopRetry.heldUnplaced');
  if (facts.fighting) return t('automation.loopRetry.heldFight');
  if (facts.running) return t('automation.loopRetry.heldRunning');
  if (facts.moving) return t('automation.loopRetry.heldMoving');
  if (facts.onTrip) return t('automation.loopRetry.heldTrip');
  if (facts.partyHolds) return t('automation.loopRetry.heldParty');
  return null;
}

/** Nothing is wanted, the fetch is not the lap's to start, or these items for this way. */
export type LapFetch =
  | { kind: 'nothing' }
  | { kind: 'refused'; why: string }
  | { kind: 'fetch'; way: Route; wanted: Wanted[] };

/** `leg` is the lap's own plan to its stop; `planned` gives each item its planned source. */
export function lapFetch(
  leg: Route | string,
  planned: (items: readonly WantedItem[]) => Wanted[]
): LapFetch {
  const way = typeof leg === 'string' || !leg.blocked ? undefined : leg.unlocks;
  const items = way === undefined ? [] : itemsWanted(way);
  if (way === undefined || items.length === 0) return { kind: 'nothing' };
  const wanted = planned(items);
  const unplanned = wanted.find((item) => item.from === undefined);
  if (unplanned !== undefined) {
    const why = t('automation.loopRetry.noPlannedSource', { item: unplanned.name });
    return { kind: 'refused', why };
  }
  const fought = wanted.find((item) => item.from?.step.kind === 'kill');
  if (fought !== undefined) {
    return { kind: 'refused', why: t('automation.loopRetry.needsFight', { item: fought.name }) };
  }
  return { kind: 'fetch', way, wanted };
}
