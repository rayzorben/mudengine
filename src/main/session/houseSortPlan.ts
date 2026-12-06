/**
 * What the ganghouse sort reads of the world (`HouseSort`): the house the
 * character stands in and its pins (`ganghouseAt`, `houseLayout`), and where
 * an item lying in one of its rooms goes, by its realm row alone
 * (`sortCategory`). An item the realm placed in that room stays; a name no one
 * row answers to is unknown. See `mudengine-automation` › `parts/gear.md` ›
 * *Sorting the ganghouse*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { entityNumber, type ItemEntity } from '../../shared/entities';
import {
  houseLayout,
  sortCategory,
  type HouseSortPlan,
  type SortPlace
} from '../../shared/houseSort';
import type { RoomId, WorldItem, WorldRoom } from '../../shared/world';
import { ganghouseAt, type HouseWorld } from '../world/ganghouses';
import { sortRowOf, type SortRowWorld } from '../world/sortRows';

export type HouseSortWorld = Omit<HouseWorld, 'item'> &
  SortRowWorld & {
    byId(id: RoomId): WorldRoom | undefined;
    item(id: number): WorldItem | undefined;
  };

/** The house around `here` and what each of its rooms holds, or why there is none. */
export function planHouseSort(
  world: HouseSortWorld | undefined,
  here: RoomId | null
): HouseSortPlan | string {
  if (world === undefined) return t('session.loop.noRealmData');
  if (here === null) return t('session.loop.unknownRoom');
  const house = ganghouseAt(world, here);
  if (house === null) return t('automation.houseSort.refusalNotInHouse');
  if (house.rooms.length < 2) return t('automation.houseSort.refusalNoRooms');
  const rooms = house.rooms.map((each) => each.room);
  return { house: house.house, rooms, layout: houseLayout(house.rooms) };
}

/** Where an item lying in `room` belongs, read off its realm row. */
export function houseSortPlace(
  world: HouseSortWorld | undefined,
  item: ItemEntity,
  room: RoomId
): SortPlace {
  const row = rowOf(world, item);
  if (world === undefined || row === undefined) return { kind: 'unknown' };
  if (world.byId(room)?.placed?.includes(row.id) === true) return { kind: 'stays' };
  const { junkShelf, classGearMax, wandMaxDamage } = tuning().houseSort;
  const limits = { junkShelf, classGearMax, wandMaxDamage };
  const { category, rule } = sortCategory(sortRowOf(world, row), limits);
  return { kind: 'home', category, rule };
}

/** What one copy weighs by its realm row, or null where no one row answers or it states none. */
export function houseSortWeight(
  world: Pick<HouseSortWorld, 'item'> | undefined,
  item: ItemEntity
): number | null {
  return rowOf(world, item)?.encumbrance ?? null;
}

/** The one realm row a floor pile answers to, or undefined where none does. */
function rowOf(
  world: Pick<HouseSortWorld, 'item'> | undefined,
  item: ItemEntity
): WorldItem | undefined {
  const id = entityNumber(item);
  return id === null ? undefined : world?.item(id);
}
