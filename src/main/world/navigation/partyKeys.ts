/**
 * The items a way's `Item:` exits ask of everyone who walks it. The server
 * moves each follower through the leader's exit by the exit's own test
 * (`Exits.cs`, `TryMoveThroughExit(partyperson, PartyMemberFollowing)`), and
 * `ItemRequiredExit` answers a follower without the item with its refusal
 * and drops them from the party: a reading of the source, and Festus's wire
 * on 2026-12-10, where Brackle and Squirrelsp stopped following at an exit
 * his climbing harness opened. A locked door stays open behind the leader
 * and a lever is pulled once, so neither is asked of a member.
 * `mudengine-world` › `parts/routing.md`.
 */
import type { RouteStep } from '../../../shared/world';
import { standingRequirement, type Standing } from './exitFamily';

/** One `Item:` exit on a way: the step that takes it. */
export type KeyedExit = Pick<RouteStep, 'from' | 'direction'> & {
  /** The room it leads into, for a reader. */
  into: string;
};

/** An item some exit on a way asks of every walker, with each exit asking it. */
export interface WayKey {
  item: { id: number; name: string };
  /** At least the one that asked. */
  exits: [KeyedExit, ...KeyedExit[]];
}

/**
 * The items these steps' `Item:` exits ask for, folded per item in the order
 * first met, whatever the pack holds: a leader carrying one still has a party
 * to ask. An exit the server family loads plain asks nothing, and neither
 * does an item the realm does not name.
 */
export function keysAlong(
  steps: readonly RouteStep[],
  itemName: (item: number) => string | undefined,
  standing: Standing = {}
): WayKey[] {
  const found = new Map<number, WayKey>();
  for (const step of steps) {
    const asked = standingRequirement(step.requirement, step.from, step.direction, standing);
    if (asked?.kind !== 'item' || asked.keyId === undefined) continue;
    const name = itemName(asked.keyId);
    if (name === undefined) continue;
    const exit: KeyedExit = { from: step.from, direction: step.direction, into: step.name };
    const key = found.get(asked.keyId);
    if (key === undefined)
      found.set(asked.keyId, { item: { id: asked.keyId, name }, exits: [exit] });
    else key.exits.push(exit);
  }
  return [...found.values()];
}
