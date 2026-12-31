/**
 * The word a room spell's effect goes by where it is no share of health: on
 * the route's steps (`RouteStep.hazardKind`), its hazards and what the router
 * marks. One order for all of them: what moves the character is a wall and is
 * said first, then a damage the realm states has a figure and no word.
 */
import type { RouteStep, SpellHazard } from './world';

export type RoomHazardKind = NonNullable<RouteStep['hazardKind']>;

export function hazardKindOf(
  hazard: Pick<SpellHazard, 'relocates' | 'damage' | 'unread' | 'summons'>
): RoomHazardKind | undefined {
  if (hazard.relocates === true) return 'moves';
  if (hazard.damage !== undefined) return undefined;
  if (hazard.unread === true) return 'unread';
  return hazard.summons === true ? 'summons' : undefined;
}
