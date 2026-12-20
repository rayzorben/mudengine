import { memo, useCallback, useMemo, useState } from 'react';

import EntityName, { RoomName, type Inspect } from './EntityName';
import { Figure } from './GearTripFace';
import Icon from './Icon';
import { useLoaded } from '../hooks/useLoaded';
import { copperWords, priceWords, unpricedWords } from '../lib/gearPicks';
import { t } from '../lib/i18n';
import {
  cashStand,
  checkedOffers,
  scrollCost,
  scrollTripPicks,
  type CashStand
} from '../lib/scrollPicks';
import type { GearPick } from '@shared/gearTrip';
import type { IpcApi } from '@shared/ipc';
import type { ScrollOffer } from '@shared/learning';

/**
 * The Gear card's Spells face: a tile for each spell this character could
 * learn and has not, with the scroll that teaches it, its price, the shop and
 * room selling it and the steps there, checked to buy and a click to leave
 * it. One the server may refuse (the spell list or a level unread) starts
 * unchecked, with a chip saying why. At the head, what the checked scrolls
 * cost against the purse and the bank; *Plan the trip* hands them to the gear
 * trip, which draws from a bank where the purse is short, buys each scroll
 * and reads it.
 */
export interface GearSpellsFaceProps {
  load(): ReturnType<IpcApi['gearScrolls']>;
  /** Changes when the level or the pack does, and with the card's refresh. */
  askKey: string;
  purse: number | null;
  /** Every bank on record, in copper; null where none is. */
  banked: number | null;
  /** Plans the trip for these scrolls; the card shows it on its Trip face. */
  onPlan(picks: GearPick[]): void;
  planning: boolean;
  /** A gear trip under way, which another plan would not start beside. */
  running: boolean;
  inspect: Inspect | undefined;
  /** Opens the route panel at a shop's room. Null on a pinned float, which cannot. */
  goToRoom: ((room: string) => void) | null;
}

function GearSpellsFace({
  load,
  askKey,
  purse,
  banked,
  onPlan,
  planning,
  running,
  inspect,
  goToRoom
}: GearSpellsFaceProps) {
  const { value: offers, loading, failed } = useLoaded(load, askKey);
  /** Scroll rows the player clicked away from how they start (`startsChecked`). */
  const [flipped, setFlipped] = useState<ReadonlySet<number>>(new Set());

  const toggle = useCallback((item: number) => {
    setFlipped((was) => {
      const next = new Set(was);
      if (next.has(item)) next.delete(item);
      else next.add(item);
      return next;
    });
  }, []);

  const checked = useMemo(() => checkedOffers(offers ?? [], flipped), [offers, flipped]);
  const isChecked = (offer: ScrollOffer): boolean => checked.includes(offer);
  const cost = scrollCost(checked);
  const cash = cashStand(cost.copper, purse, banked);
  const plan = useCallback(() => onPlan(scrollTripPicks(checked)), [onPlan, checked]);

  const said =
    failed !== null
      ? t('cards.gear.failed', { why: failed })
      : offers === null
        ? loading
          ? t('cards.gear.spellsLoading')
          : t('cards.gear.spellsUnread')
        : offers.length === 0
          ? t('cards.gear.spellsNone')
          : null;

  return (
    <>
      {said === null ? (
        <div className="gear-figures">
          <Figure label={t('cards.gear.figureCost')} value={copperWords(cost.copper)} />
          <Figure
            label={t('cards.gear.spellsFigurePurse')}
            value={purse === null ? t('cards.gear.spellsUnreadValue') : copperWords(purse)}
          />
          <Figure
            label={t('cards.gear.spellsFigureBank')}
            value={banked === null ? t('cards.gear.spellsUnreadValue') : copperWords(banked)}
          />
          <Figure
            label={t('cards.gear.spellsFigureCash')}
            tone={toneOf(cash.stand)}
            value={standWords(cash)}
          />
        </div>
      ) : null}
      <div className="scroller gear-scroller">
        {said !== null ? (
          <p className="gear-reach">{said}</p>
        ) : (
          <ul className="spell-scrolls tile-grid" data-loading={loading ? 'true' : 'false'}>
            {(offers ?? []).map((offer) => (
              <ScrollTile
                checked={isChecked(offer)}
                goToRoom={goToRoom}
                inspect={inspect}
                key={offer.item}
                offer={offer}
                onToggle={toggle}
              />
            ))}
          </ul>
        )}
      </div>
      <footer className="gear-bar">
        <div className="gear-bar-figures">
          <span className="gear-bar-words">{spendWords(cost)}</span>
        </div>
        <button
          className="primary gear-plan"
          disabled={cost.count === 0 || planning || running}
          onClick={plan}
          type="button"
        >
          <Icon name="route" /> {planning ? t('cards.gear.planning') : t('cards.gear.plan')}
        </button>
      </footer>
    </>
  );
}

export default memo(GearSpellsFace);

function ScrollTile({
  offer,
  checked,
  onToggle,
  inspect,
  goToRoom
}: {
  offer: ScrollOffer;
  checked: boolean;
  onToggle(item: number): void;
  inspect: Inspect | undefined;
  goToRoom: ((room: string) => void) | null;
}) {
  const facts = [
    offer.level === null ? null : t('cards.gear.level', { level: offer.level }),
    offer.mana === null ? null : t('cards.gear.spellsMana', { mana: offer.mana }),
    offer.short
  ].filter((fact): fact is string => fact !== null);
  return (
    <li className="tile spell-scroll" data-state={checked ? 'buy' : 'declined'}>
      <label className="spell-scroll-head">
        <input
          checked={checked}
          className="switch"
          name={`spell-scroll-${offer.item}`}
          onChange={() => onToggle(offer.item)}
          title={checked ? t('cards.gear.declineTitle') : t('cards.gear.buyTitle')}
          type="checkbox"
        />
        <EntityName className="gear-slot-name" inspect={inspect} name={offer.spell} />
        <span className="chip cased">{priceWords(offer.charged)}</span>
      </label>
      {facts.length === 0 ? null : <span className="spell-scroll-facts">{facts.join(' · ')}</span>}
      <span className="spell-scroll-item">
        <EntityName inspect={inspect} name={offer.name} />
      </span>
      <span className="spell-scroll-where">
        <Icon name="route" />
        <RoomName open={goToRoom} room={offer.room}>
          {offer.place === null
            ? offer.shop
            : t('cards.gear.spellsAt', { shop: offer.shop, place: offer.place })}
        </RoomName>
        <span className="chip quiet cased">
          {offer.moves === 1
            ? t('cards.gear.legSteps.one')
            : t('cards.gear.legSteps.many', { steps: offer.moves })}
        </span>
      </span>
      {offer.verdict === 'unknown' ? (
        <span className="chip warn cased">{t('cards.gear.spellsMaybe')}</span>
      ) : null}
    </li>
  );
}

function toneOf(stand: CashStand): 'ok' | 'warn' | 'bad' | undefined {
  switch (stand) {
    case 'purse':
      return 'ok';
    case 'bank':
      return 'warn';
    case 'short':
      return 'bad';
    case 'unread':
      return undefined;
    default: {
      const never: never = stand;
      return never;
    }
  }
}

function standWords(cash: ReturnType<typeof cashStand>): string {
  switch (cash.stand) {
    case 'purse':
      return t('cards.gear.spellsCashPurse');
    case 'bank':
      return t('cards.gear.spellsCashBank', { draw: copperWords(cash.draw) });
    case 'short':
      return t('cards.gear.spellsCashShort', { short: copperWords(cash.short) });
    case 'unread':
      return t('cards.gear.spellsCashUnread');
    default: {
      const never: never = cash.stand;
      return never;
    }
  }
}

function spendWords(cost: ReturnType<typeof scrollCost>): string {
  const words =
    cost.count === 0
      ? t('cards.gear.spellsPickedNone')
      : cost.count === 1
        ? t('cards.gear.spellsPicked.one', { cost: copperWords(cost.copper) })
        : t('cards.gear.spellsPicked.many', {
            count: cost.count,
            cost: copperWords(cost.copper)
          });
  return cost.unpriced > 0 ? `${words} ${unpricedWords(cost.unpriced)}` : words;
}
