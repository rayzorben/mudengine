/**
 * The Gear card's Spells face arithmetic: the scrolls still checked, what they
 * cost, and whether the purse, the bank or neither covers it. Pure, so a click
 * redraws without asking main. The trip draws from a bank on its own where the
 * purse is short (`planGearTrip`); this only says so ahead of the plan.
 */
import type { GearPick } from '@shared/gearTrip';
import type { ScrollOffer } from '@shared/learning';

/** Where the copper for the checked scrolls comes from. */
export type CashStand = 'unread' | 'purse' | 'bank' | 'short';

export interface ScrollCost {
  count: number;
  copper: number;
  /** Checked scrolls the realm states no price for: `copper` is then a floor. */
  unpriced: number;
}

/** A scroll the server will teach starts checked; one it may refuse starts unchecked. */
export function startsChecked(offer: Pick<ScrollOffer, 'verdict'>): boolean {
  return offer.verdict === 'learns';
}

/** The checked offers: how each starts, less or plus those the player clicked (`flipped`, by scroll row). */
export function checkedOffers(
  offers: readonly ScrollOffer[],
  flipped: ReadonlySet<number>
): ScrollOffer[] {
  return offers.filter((offer) => startsChecked(offer) !== flipped.has(offer.item));
}

export function scrollCost(checked: readonly ScrollOffer[]): ScrollCost {
  let copper = 0;
  let unpriced = 0;
  for (const offer of checked) {
    if (offer.charged === null) unpriced += 1;
    else copper += offer.charged;
  }
  return { count: checked.length, copper, unpriced };
}

/**
 * The purse alone, the purse and the bank, or short of both. An unread purse
 * is not an empty one, and the trip walks to no bank on its account
 * (`planGearTrip`), so it is `unread`; so is a purse short of the cost with
 * no bank on record, which is not known to be short.
 */
export function cashStand(
  copper: number,
  purse: number | null,
  banked: number | null
): { stand: CashStand; draw: number; short: number } {
  if (purse === null) return { stand: 'unread', draw: 0, short: 0 };
  if (copper <= purse) return { stand: 'purse', draw: 0, short: 0 };
  if (banked === null) return { stand: 'unread', draw: 0, short: 0 };
  const draw = copper - purse;
  if (draw <= banked) return { stand: 'bank', draw, short: 0 };
  return { stand: 'short', draw: banked, short: draw - banked };
}

/** The checked scrolls as the trip asks for them: bought, then read, never worn in place of anything. */
export function scrollTripPicks(checked: readonly ScrollOffer[]): GearPick[] {
  return checked.map((offer) => ({ item: offer.item, name: offer.name, replaces: null }));
}
