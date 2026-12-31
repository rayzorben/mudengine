/**
 * What a room costs to step into for what waits there: the pass through its
 * lair or its wanderers, the run past them and the sneak that gets by unseen,
 * as the router's prices, and whether the step is expected to kill.
 * Pure over the shares a traveller answers. See `mudengine-world` ›
 * `parts/routing.md` › *What an edge costs*.
 */
import { tuning } from '../app/tuning';
import { routePrices } from '../../shared/walkChoices';
import type { RoomId, WorldRoom } from '../../shared/world';

/**
 * What a lair costs to route through, from what one pass is expected to take.
 *
 * A share of the health the character has now (`Traveller.danger`), priced
 * `dangerCost × share / (1 − share)`: the traveller's `dangerCost` for a pass
 * that takes half the bar, a tenth of that for a tenth, and a price that
 * climbs without bound as a pass approaches the whole bar — so the step from
 * *dangerous* to *deadly* is a slope and not a cliff, and a room just short
 * of `deadlyShare` is never nearly free. At `deadlyShare` and above it is a
 * wall — `wallCost`, never null, because a room the character is expected to
 * die in is still the only way there sometimes, and refusing outright would
 * hide that route rather than price it. Unknown costs nothing: an unread
 * sheet must not turn every lair in the realm into a wall.
 *
 * The old price was `dangerCost` per whole bar, forty, linear, with the wall
 * at one: a pass expected to take 99% of the bar cost thirty-nine steps and
 * one expected to take all of it cost a hundred thousand, and with the
 * lair's figure being the cost of *clearing* it rather than crossing it,
 * every lair on a level-11 character's way to the Black Mountains was the
 * second kind. The router then minimised the count of walls and nothing
 * else, and chose a keyed door and 472 steps to save five of them.
 */
export function dangerPenalty(
  share: number | null,
  ceiling: number = tuning().world.wallCost,
  dangerCost: number = routePrices(undefined).dangerCost
): number {
  if (share === null || !Number.isFinite(share) || share <= 0) return 0;
  const { deadlyShare } = tuning().world;
  if (share >= deadlyShare) return ceiling;
  // Capped at the ceiling, so a share just under `deadlyShare` never prices
  // above the room that reached it.
  const remaining = Math.max(1 - share, 1e-6);
  return Math.min(ceiling, Math.round((dangerCost * share) / remaining));
}

/**
 * Whether a room's run figure stands beside its pass share rather than for it
 * (todo 25). A lair's run is the lair's whole fight, so it replaces the share
 * once run; a room with no lair is run on its group's wanderers, while the
 * share is the monsters the wire timed walking in (`roadPass`), two facts.
 */
export function runBesidePass(room: WorldRoom): boolean {
  return room.lair === undefined;
}

/**
 * Whether a step is one the character is expected to die on: a run past it at
 * `deadlyRun`, or its pass's share at `deadlyShare` where the run does not
 * stand for it (`runBesidePass`); or a room spell taking the whole bar. The
 * facts are different and what they mean for the reader is the same one.
 */
export function stepIsDeadly(
  runDeath: number | null,
  danger: number | null,
  hazard: number | null,
  beside: boolean
): boolean {
  const { deadlyRun, deadlyShare } = tuning().world;
  const run = runDeath !== null && runDeath >= deadlyRun;
  const pass = (beside || runDeath === null) && (danger ?? 0) >= deadlyShare;
  return run || pass || (hazard ?? 0) >= deadlyShare;
}

/** A lair's pass share less the chance a sneak gets by it unseen (`Traveller.unseen`). */
export function pastUnseen(
  share: number | null,
  room: WorldRoom,
  from: RoomId,
  unseen: ((room: WorldRoom, from: RoomId) => number) | undefined
): number | null {
  if (share === null || room.lair === undefined || unseen === undefined) return share;
  return share * (1 - unseen(room, from));
}

/** What a room's run and pass cost a step (`runPenalty`), taken together as `runBesidePass` says. */
export function roomRisk(
  room: WorldRoom,
  death: number | null,
  share: () => number | null,
  dangerCost: number
): number {
  if (!runBesidePass(room)) return runPenalty(death, death === null ? share() : null, dangerCost);
  return (death === null ? 0 : runPenalty(death, null)) + runPenalty(null, share(), dangerCost);
}

/**
 * What a lair costs to route past, priced as a run (todo 23): the chance of
 * dying on it, `runDeathCost × death / (1 − death)`, up to `nearWallCost`.
 * **Never a wall** (the user, 2026-10-07): a run that likely kills is dear
 * enough that any way round it is taken, and the only way there is still
 * planned with its chance on the button. Where the fight has not run, the
 * pass's share prices it on `dangerPenalty`'s slope under the same ceiling.
 */
export function runPenalty(
  death: number | null,
  share: number | null,
  dangerCost: number = routePrices(undefined).dangerCost
): number {
  const { nearWallCost, runDeathCost } = tuning().world;
  if (death === null) return dangerPenalty(share, nearWallCost, dangerCost);
  if (!Number.isFinite(death) || death <= 0) return 0;
  const remaining = Math.max(1 - death, 1e-6);
  return Math.min(nearWallCost, Math.round((runDeathCost * death) / remaining));
}
