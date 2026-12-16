import { useMemo, useState } from 'react';

import AddButton from './AddButton';
import Icon, { type IconName } from './Icon';
import NameCombo from './NameCombo';
import { t } from '../lib/i18n';
import {
  choicesFor,
  DEFAULT_SITUATION,
  filledFromWorn,
  layOut,
  missingFrom,
  replacedBy,
  sameSituation,
  setFor,
  situationsOf,
  withItem,
  withoutSet,
  type Situation,
  type Tile
} from '../lib/gearSets';
import type { GearSet, GearWhen } from '@shared/gear';
import type { GearSetChoices } from '@shared/gearSetChoices';
import { sameItem } from '@shared/items';
import { joinNames } from '@shared/values';

export interface GearSetBodyProps {
  sets: readonly GearSet[];
  /** The monsters the realm names, suggested for a fighting set; the Global page has none. */
  mobs: readonly string[];
  /** The character's inventory and the saved sets' slots; null on the Global page or while not asked. */
  choices: GearSetChoices | null;
  /** Distinguishes the two forms' controls for the harnesses and for labels. */
  namePrefix: string;
  onChange(sets: GearSet[]): void;
}

const WHEN_ICON: Record<GearWhen, IconName> = {
  default: 'shirtWorn',
  moving: 'run',
  backstab: 'eyeOff',
  'resting-hp': 'heart',
  'resting-mana': 'bolt',
  fighting: 'crosshair'
};

/** What a situation is called on the rail, and what a set made for it is named in the file. */
function situationWord(at: Situation): string {
  switch (at.when) {
    case 'default':
      return t('settings.gear.whenDefault');
    case 'moving':
      return t('settings.gear.whenMoving');
    case 'backstab':
      return t('settings.gear.whenBackstab');
    case 'resting-hp':
      return t('settings.gear.whenRestingHp');
    case 'resting-mana':
      return t('settings.gear.whenRestingMana');
    case 'fighting':
      return t('settings.gear.whenFightingMob', { mob: at.mob });
    default: {
      const unreachable: never = at.when;
      return unreachable;
    }
  }
}

/**
 * The equipment sets on the body (the user, 2026-12-15): the situations down
 * the side, Default first, and the chosen one's set drawn over the slots. A
 * slot the set fills shows its item over what is worn there now; a press on a
 * slot offers the carried items that go in it. Default is the kit worn while
 * fighting and whenever nothing else applies; a slot it leaves empty shows
 * what is worn there, and Fill From What I'm Wearing writes those in. An item
 * a set names and the inventory lacks is marked on its slot.
 *
 * The item field stays typable, as every realm list on this screen does: a
 * character out of the realm has no inventory to pick from.
 */
export default function GearSetBody({
  sets,
  mobs,
  choices,
  namePrefix,
  onChange
}: GearSetBodyProps): React.JSX.Element {
  /** Monsters added here whose set has no item yet, so the file holds no set for them. */
  const [added, setAdded] = useState<string[]>([]);
  const [newMob, setNewMob] = useState('');
  const situations = useMemo(() => situationsOf(sets, added), [sets, added]);
  /** The situation shown. Opens on Default. */
  const [at, setAt] = useState<Situation>(DEFAULT_SITUATION);
  /** The slot being filled, with the name typed so far, so a half-typed name keeps its place. */
  const [held, setHeld] = useState<{ key: string; item: string } | null>(null);

  const set = setFor(sets, at);
  const wear = set?.wear ?? [];
  const { tiles, other, read } = layOut(wear, choices, held);
  const picking = tiles.find((tile) => tile.key === held?.key);
  const back = replacedBy(tiles);
  const missing = missingFrom(wear, choices);
  const isDefault = at.when === 'default';
  const fillable = isDefault && tiles.some((tile) => tile.item === null && tile.worn !== null);

  const show = (next: Situation): void => {
    setAt(next);
    setHeld(null);
  };
  const put = (tile: Tile, value: string): void => {
    onChange(withItem(sets, at, situationWord(at), tile.item, value));
    setHeld({ key: tile.key, item: value });
  };
  const addMonster = (): void => {
    const mob = newMob.trim();
    if (mob.length === 0) return;
    setAdded((before) => [...before, mob]);
    setNewMob('');
    show({ when: 'fighting', mob });
  };

  return (
    <div className="gear-body" data-setting="automation.gear.sets">
      <div aria-label={t('settings.gear.situationsAria')} className="gear-rail" role="group">
        {situations.map((each) => {
          const named = setFor(sets, each)?.wear ?? [];
          const lacking = missingFrom(named, choices).length > 0;
          return (
            <button
              aria-pressed={sameSituation(at, each)}
              className="gear-situation"
              data-when={each.when === 'fighting' ? 'monster' : each.when}
              key={`${each.when}:${each.mob}`}
              onClick={() => show(each)}
              title={lacking ? t('settings.gear.missingTitle') : undefined}
              type="button"
            >
              <Icon name={WHEN_ICON[each.when]} />
              <span>{situationWord(each)}</span>
              <span className="gear-count" data-empty={named.length === 0} data-missing={lacking}>
                {lacking && <Icon name="alertTriangle" />}
                {named.length}
              </span>
            </button>
          );
        })}
        <div className="gear-rail-add">
          <NameCombo
            ariaLabel={t('settings.gear.addMobAria')}
            name={`${namePrefix}-mob`}
            onChange={setNewMob}
            options={mobs}
            placeholder={t('settings.gear.addMobPlaceholder')}
            value={newMob}
          />
          <AddButton label={t('settings.gear.addMob')} onClick={addMonster} />
        </div>
      </div>

      <div className="gear-side" data-when={at.when === 'fighting' ? 'monster' : at.when}>
        <div className="gear-doll">
          {tiles.map((tile) => {
            const shown = tile.item ?? tile.worn;
            const swapped = tile.item !== null;
            const lacking = tile.item !== null && missing.includes(tile.item);
            return (
              <button
                aria-label={t('settings.gear.slotAria', {
                  slot: tile.slot,
                  item: shown ?? t('settings.gear.slotEmpty')
                })}
                aria-pressed={picking?.key === tile.key}
                className="gear-tile"
                data-missing={lacking}
                data-slot={tile.key}
                data-swap={swapped}
                key={tile.key}
                onClick={() => setHeld({ key: tile.key, item: tile.item ?? '' })}
                type="button"
              >
                <span className="gear-tile-slot">{tile.slot}</span>
                <span className="gear-tile-item" data-empty={shown === null}>
                  {shown ?? (read ? t('settings.gear.slotEmpty') : '')}
                </span>
                {tile.item !== null && tile.worn !== null && !sameItem(tile.worn, tile.item) && (
                  <s className="gear-tile-was">{tile.worn}</s>
                )}
                {lacking && (
                  <span className="gear-tile-missing">
                    <Icon name="alertTriangle" />
                    {t('settings.gear.notCarried')}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {picking !== undefined && (
          <div className="gear-pick">
            <span className="gear-tile-slot">{picking.slot}</span>
            <NameCombo
              ariaLabel={t('settings.gear.pickAria', { slot: picking.slot })}
              name={`${namePrefix}-item`}
              onChange={(value) => put(picking, value)}
              options={choicesFor(picking, wear, choices)}
              placeholder={t('settings.gear.pickPlaceholder')}
              value={picking.item ?? ''}
            />
            {picking.item !== null && (
              <button className="quiet" onClick={() => put(picking, '')} type="button">
                {t('settings.gear.leaveWorn')}
              </button>
            )}
          </div>
        )}

        {other.length > 0 && (
          <ul className="gear-other">
            <li className="gear-tile-slot">{t('settings.gear.other')}</li>
            {other.map((item) => (
              <li key={item}>
                <span>{item}</span>
                <button
                  aria-label={t('settings.gear.otherRemoveAria', { item })}
                  className="quiet"
                  onClick={() => onChange(withItem(sets, at, '', item, ''))}
                  type="button"
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {missing.length > 0 && (
          <p className="gear-missing-note" role="status">
            <Icon name="alertTriangle" />
            <span>
              {missing.length === 1
                ? t('settings.gear.missing.one', { items: joinNames(missing) })
                : t('settings.gear.missing.many', { items: joinNames(missing) })}
            </span>
          </p>
        )}
        <p className="settings-note">
          {isDefault
            ? t('settings.gear.defaultNote')
            : back.length === 1
              ? t('settings.gear.goesBack.one', { items: joinNames(back) })
              : back.length > 1
                ? t('settings.gear.goesBack.many', { items: joinNames(back) })
                : t('settings.gear.pickHint')}
        </p>
        {!read && <p className="settings-note">{t('settings.gear.noInventory')}</p>}
        {fillable && (
          <button
            className="quiet gear-fill"
            onClick={() => onChange(filledFromWorn(sets, tiles, situationWord(at)))}
            title={t('settings.gear.fillFromWornHint')}
            type="button"
          >
            <Icon name="shirtWorn" />
            <span>{t('settings.gear.fillFromWorn')}</span>
          </button>
        )}
        {set !== undefined && (
          <button
            className="quiet gear-clear"
            onClick={() => {
              onChange(withoutSet(sets, at));
              setHeld(null);
            }}
            type="button"
          >
            <Icon name="close" />
            <span>{t('settings.gear.clear')}</span>
          </button>
        )}
      </div>
    </div>
  );
}
