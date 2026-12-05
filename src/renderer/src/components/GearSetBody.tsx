import { useMemo, useState } from 'react';

import AddButton from './AddButton';
import Icon, { type IconName } from './Icon';
import NameCombo from './NameCombo';
import { t } from '../lib/i18n';
import {
  choicesFor,
  layOut,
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
  moving: 'run',
  backstab: 'eyeOff',
  'resting-hp': 'heart',
  'resting-mana': 'bolt',
  meditating: 'moon',
  fighting: 'sword'
};

function whenWord(when: GearWhen): string {
  switch (when) {
    case 'moving':
      return t('settings.gear.whenMoving');
    case 'backstab':
      return t('settings.gear.whenBackstab');
    case 'resting-hp':
      return t('settings.gear.whenRestingHp');
    case 'resting-mana':
      return t('settings.gear.whenRestingMana');
    case 'meditating':
      return t('settings.gear.whenMeditating');
    case 'fighting':
      return t('settings.gear.whenFighting');
    default: {
      const unreachable: never = when;
      return unreachable;
    }
  }
}

/** What a situation is called on the rail, and what a set made for it is named in the file. */
function situationWord(at: Situation): string {
  return at.mob.length > 0
    ? t('settings.gear.whenFightingMob', { mob: at.mob })
    : whenWord(at.when);
}

/**
 * The equipment sets on the body (the user, 2026-12-04): the situations down
 * the side, and the chosen one's set drawn over the slots. A slot the set
 * fills shows its item over what is worn there now; a press on a slot offers
 * the carried items that go in it. There is no set for the rest of the time:
 * Worn Now is the inventory's own reading, and what a set replaces goes back
 * on (`wornBefore`).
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
  /** The situation shown; null is Worn Now. Opens on the first set written. */
  const [at, setAt] = useState<Situation | null>(
    () => situations.find((each) => setFor(sets, each) !== undefined) ?? situations[0] ?? null
  );
  /** The slot being filled, with the name typed so far, so a half-typed name keeps its place. */
  const [held, setHeld] = useState<{ key: string; item: string } | null>(null);

  const set = at === null ? undefined : setFor(sets, at);
  const wear = set?.wear ?? [];
  const { tiles, other, read } = layOut(wear, choices, held);
  const picking = at === null ? undefined : tiles.find((tile) => tile.key === held?.key);
  const back = replacedBy(tiles);

  const show = (next: Situation | null): void => {
    setAt(next);
    setHeld(null);
  };
  const put = (tile: Tile, value: string): void => {
    if (at === null) return;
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
        <button
          aria-pressed={at === null}
          className="gear-situation"
          onClick={() => show(null)}
          type="button"
        >
          <Icon name="shirtWorn" />
          <span>{t('settings.gear.wornNow')}</span>
        </button>
        {situations.map((each) => {
          const count = setFor(sets, each)?.wear.length ?? 0;
          return (
            <button
              aria-pressed={at !== null && sameSituation(at, each)}
              className="gear-situation"
              data-when={each.mob.length > 0 ? 'monster' : each.when}
              key={`${each.when}:${each.mob}`}
              onClick={() => show(each)}
              type="button"
            >
              <Icon name={each.mob.length > 0 ? 'crosshair' : WHEN_ICON[each.when]} />
              <span>{situationWord(each)}</span>
              <span className="gear-count" data-empty={count === 0}>
                {count}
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

      <div
        className="gear-side"
        data-when={at === null ? 'worn' : at.mob.length > 0 ? 'monster' : at.when}
      >
        <div className="gear-doll">
          {tiles.map((tile) => {
            const shown = tile.item ?? tile.worn;
            const swapped = tile.item !== null;
            return (
              <button
                aria-label={t('settings.gear.slotAria', {
                  slot: tile.slot,
                  item: shown ?? t('settings.gear.slotEmpty')
                })}
                aria-pressed={picking?.key === tile.key}
                className="gear-tile"
                data-slot={tile.key}
                data-swap={swapped}
                disabled={at === null}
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
                  onClick={() => at !== null && onChange(withItem(sets, at, '', item, ''))}
                  type="button"
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <p className="settings-note">
          {at === null
            ? t('settings.gear.wornNowNote')
            : back.length === 1
              ? t('settings.gear.goesBack.one', { items: joinNames(back) })
              : back.length > 1
                ? t('settings.gear.goesBack.many', { items: joinNames(back) })
                : t('settings.gear.pickHint')}
        </p>
        {!read && <p className="settings-note">{t('settings.gear.noInventory')}</p>}
        {at !== null && set !== undefined && (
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
