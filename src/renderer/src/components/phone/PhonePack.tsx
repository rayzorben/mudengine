/**
 * The phone's Pack, as a ledger (Ray's pick, 2026-12-05): the load and the
 * coins, a find field and filters, then a row per kind of thing with its
 * count, grouped worn, carried and keys. Each row has the item's picture,
 * its name as the server printed it, where it is worn or what it is, its
 * damage or its AC and DR in the game's units, and its weight. The tokens fold into one row. Until the
 * pack has been listed it says so, rather than showing an empty pack.
 */
import { memo, useMemo, useState } from 'react';

import {
  DENOMINATIONS,
  type CarriedItem,
  type CharacterState,
  type RealmFamily
} from '@shared/character';
import { countedEntries, countedLabel } from '@shared/items';
import { useFirstPicture } from '../../hooks/useFirstPicture';
import { useItemArt } from '../../hooks/useItemArt';
import { COIN_NAME } from '../../lib/coins';
import { t } from '../../lib/i18n';
import { coinPicture, pictureOf, type ItemArtIndex } from '../../lib/itemArt';
import { itemCount, loadOf, weightOf, weightText, type Weight } from '../../lib/packGroups';
import { LEDGER_FILTERS, ledgerOf, type LedgerFilter } from '../../lib/packLedger';
import { armourText, figure } from '../../lib/stats';
import LoadBar from '../game/LoadBar';

const FIND = t('phone.pack.find');

/** A filter's name, and the heading of the group it shows. */
const FILTER_LABEL: Record<LedgerFilter, string> = {
  all: t('phone.pack.filter.all'),
  worn: t('phone.pack.filter.worn'),
  carried: t('phone.pack.filter.carried'),
  keys: t('phone.pack.filter.keys'),
  weapons: t('phone.pack.filter.weapons')
};

/** A picture, or the ground where none was drawn: the name is beside it already. */
const Picture = memo(function Picture({ src }: { src: string | null }) {
  const { src: shown, failed } = useFirstPicture([src]);
  return shown === null ? (
    <span aria-hidden="true" className="phone-ledger-pic" />
  ) : (
    <img
      alt=""
      className="phone-ledger-pic"
      decoding="async"
      loading="lazy"
      onError={failed}
      src={shown}
    />
  );
});

function Row({
  name,
  picture,
  chip,
  weapon,
  figures,
  weight
}: {
  name: string;
  picture: string | null;
  chip: string | null;
  weapon: boolean;
  figures: string | null;
  /** Null where nothing weighs it: a key the listing names without a row. */
  weight: Weight | null;
}) {
  const known = weight === null || weight.unknown > 0 ? null : weight.known;
  return (
    <li className="phone-ledger-row">
      <Picture src={picture} />
      <div>
        <b>{name}</b>
        <small>
          {chip !== null && <em data-weapon={weapon ? 'true' : undefined}>{chip}</em>}
          {figures}
        </small>
      </div>
      <span className="phone-ledger-enc">
        {figure(known)}
        <small>{t('phone.pack.enc')}</small>
      </span>
    </li>
  );
}

/** What a row says under its name: a weapon's damage, else armour class and damage resistance. */
function figuresOf(item: CarriedItem): string | null {
  if (item.weapon !== undefined)
    return t('phone.pack.damage', { min: item.weapon.min, max: item.weapon.max });
  return armourText(item.armour?.ac, item.armour?.dr);
}

function ItemRow({
  item,
  art,
  realm
}: {
  item: CarriedItem;
  art: ItemArtIndex | null;
  realm: RealmFamily | null;
}) {
  const where = item.equipped ? (item.slot ?? t('cards.inventory.inUseStatus')) : null;
  return (
    <Row
      chip={item.weapon !== undefined ? t('phone.pack.weapon') : where}
      figures={figuresOf(item)}
      name={countedLabel(item)}
      picture={art === null ? null : pictureOf(art, realm, item)}
      weapon={item.weapon !== undefined}
      weight={weightOf([item])}
    />
  );
}

function Group({ label, count, weight }: { label: string; count: number; weight: string | null }) {
  return (
    <h3 className="phone-ledger-group">
      {label}
      <small>{weight === null ? count : t('game.pack.groupMeta', { count, weight })}</small>
    </h3>
  );
}

function PhonePack({ character }: { character: CharacterState }) {
  const art = useItemArt();
  const { inventory, realm } = character;
  const [filter, setFilter] = useState<LedgerFilter>('all');
  const [find, setFind] = useState('');
  const ledger = useMemo(() => ledgerOf(inventory, filter, find), [inventory, filter, find]);
  const load = useMemo(() => loadOf(inventory), [inventory]);
  if (ledger === null) return <p className="phone-quiet">{t('game.pack.notListed')}</p>;
  const coins = DENOMINATIONS.filter((one) => (inventory.coins[one] ?? 0) > 0);
  return (
    <div className="phone-ledger">
      <section className="phone-ledger-load">
        <LoadBar load={load} />
        {coins.length > 0 && (
          <ul className="phone-ledger-coins">
            {coins.map((one) => (
              <li key={one}>
                <Picture src={art === null ? null : coinPicture(art, one)} />
                {figure(inventory.coins[one] ?? 0)} {COIN_NAME[one][0]}
              </li>
            ))}
          </ul>
        )}
      </section>
      <input
        aria-label={FIND}
        className="phone-glass phone-find"
        enterKeyHint="search"
        onChange={(event) => setFind(event.target.value)}
        placeholder={FIND}
        type="search"
        value={find}
      />
      <div aria-label={t('phone.pack.filterAria')} className="phone-filters" role="group">
        {LEDGER_FILTERS.map((one) => (
          <button
            aria-pressed={one === filter}
            key={one}
            onClick={() => setFilter(one)}
            type="button"
          >
            {FILTER_LABEL[one]}
          </button>
        ))}
      </div>
      {ledger.worn.length > 0 && (
        <>
          <Group
            count={itemCount(ledger.worn)}
            label={FILTER_LABEL.worn}
            weight={weightText(weightOf(ledger.worn))}
          />
          <ul className="phone-ledger-list">
            {ledger.worn.map((item, index) => (
              <ItemRow art={art} item={item} key={`${item.name}-${index}`} realm={realm} />
            ))}
          </ul>
        </>
      )}
      {(ledger.carried.length > 0 || ledger.tokens.length > 0) && (
        <>
          <Group
            count={itemCount(ledger.carried) + ledger.tokens.length}
            label={FILTER_LABEL.carried}
            weight={weightText(weightOf([...ledger.carried, ...ledger.tokens]))}
          />
          <ul className="phone-ledger-list">
            {ledger.tokens.length > 0 && (
              <li className="phone-ledger-tokens">
                <span className="phone-ledger-stack">
                  {ledger.tokens.map((token, index) => (
                    <Picture
                      key={`${token.name}-${index}`}
                      src={art === null ? null : pictureOf(art, realm, token)}
                    />
                  ))}
                </span>
                <div>
                  <b>{t('game.pack.tokens')}</b>
                  <small>{ledger.tokens.map((token) => token.name).join(', ')}</small>
                </div>
              </li>
            )}
            {ledger.carried.map((item, index) => (
              <ItemRow art={art} item={item} key={`${item.name}-${index}`} realm={realm} />
            ))}
          </ul>
        </>
      )}
      {ledger.keys.length > 0 && (
        <>
          <Group count={ledger.keys.length} label={FILTER_LABEL.keys} weight={null} />
          <ul className="phone-ledger-list">
            {countedEntries(ledger.keys).map((key) => (
              <Row
                chip={t('phone.pack.key')}
                figures={null}
                key={key.name}
                name={countedLabel(key)}
                picture={art === null ? null : pictureOf(art, realm, { name: key.name })}
                weapon={false}
                weight={null}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default memo(PhonePack);
