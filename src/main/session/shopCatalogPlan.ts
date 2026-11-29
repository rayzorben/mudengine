/**
 * The shops a catalog walks (`ShopCatalog`): every ganghouse shop the realm
 * has (`gangShopRooms`), ordered from where the character stands by the
 * navigation engine's `roomRound`, each room once, weighed by the router's
 * cost. The shops no way reaches are kept to be said.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { RoomRoundOrder } from '../../shared/roomRound';
import { gangShopRooms, type GangShopWorld } from '../world/gangShops';
import { roomRound, type RoomRoundParts, type TourWorld } from '../world/navigation/tour';

export type ShopCatalogParts = RoomRoundParts<GangShopWorld & TourWorld>;

export function planShopCatalog(parts: ShopCatalogParts): RoomRoundOrder | string {
  const world = parts.world();
  if (world === undefined) return t('session.loop.noRealmData');
  const shops = gangShopRooms(world);
  if (shops.length === 0) return t('automation.shopCatalog.refusalNone');
  const origin = parts.here();
  if (origin === null) return t('session.loop.unknownRoom');
  const order = roomRound(world, origin, shops, tuning().shopCatalog.exactStops, parts.traveller());
  return order ?? t('automation.shopCatalog.refusalNoWay');
}
