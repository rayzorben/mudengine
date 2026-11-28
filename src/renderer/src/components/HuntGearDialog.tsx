import { useMemo } from 'react';

import HuntDialog from './HuntDialog';
import { compareSets, type CompareId } from '../lib/huntCompare';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { activeGear, withoutSet, withSet, withSetAt } from '../lib/huntRated';
import type { HuntView } from '../lib/huntView';
import { fmt, itemSummary, slotWord } from '../lib/huntWords';
import { UNKNOWN } from '@shared/template';
import { t } from '../lib/i18n';
import { SLOTS, twoHanded, type HuntCharacter } from '@shared/huntCharacter';
import { index, type HuntData } from '@shared/huntData';
import { candidates } from '@shared/huntGear';
import { HUNT_SAVED_LIMITS } from '@shared/huntSaved';

function compareWord(id: CompareId): string {
  switch (id) {
    case 'armour':
      return t('cards.hunting.compare.armour');
    case 'armourEvil':
      return t('cards.hunting.compare.armourEvil');
    case 'accuracy':
      return t('cards.hunting.compare.accuracy');
    case 'crits':
      return t('cards.hunting.compare.crits');
    case 'swing':
      return t('cards.hunting.compare.swing');
    case 'swings':
      return t('cards.hunting.compare.swings');
    case 'best':
      return t('cards.hunting.compare.best');
    case 'spellcasting':
      return t('cards.hunting.compare.spellcasting');
    case 'mana':
      return t('cards.hunting.compare.mana');
    case 'manaBack':
      return t('cards.hunting.compare.manaBack');
    case 'spellDamage':
      return t('cards.hunting.compare.spellDamage');
    case 'stealth':
      return t('cards.hunting.compare.stealth');
    case 'dodge':
      return t('cards.hunting.compare.dodge');
    case 'magicRes':
      return t('cards.hunting.compare.magicRes');
    case 'hits':
      return t('cards.hunting.compare.hits');
    case 'hitsBack':
      return t('cards.hunting.compare.hitsBack');
    case 'healing':
      return t('cards.hunting.compare.healing');
    case 'weight':
      return t('cards.hunting.compare.weight');
    case 'walk':
      return t('cards.hunting.compare.walk');
    case 'hitMagic':
      return t('cards.hunting.compare.hitMagic');
    case 'negated':
      return t('cards.hunting.compare.negated');
    default: {
      const unhandled: never = id;
      return String(unhandled);
    }
  }
}

/** What each gear set gets at the spot that is open, where that set is priced. */
function expAtSpot(view: HuntView): { name: string; cells: (number | null)[] } | null {
  const row = view.selected;
  if (row === null) return null;
  return {
    name: row.kind === 'loop' ? row.loop.name : row.lair.name,
    cells: view.sets.map((set) => {
      if (set === null) return null;
      if (row.kind === 'lair') return set.lairs.get(row.lair.g)?.expPerHour ?? null;
      const loop = set.loops.get(row.loop.name);
      return loop === undefined ? null : loop.blocked !== null ? 0 : loop.expPerHour;
    })
  };
}

export interface HuntGearDialogProps {
  store: HuntPlanStore;
  view: HuntView;
  data: HuntData;
  char: HuntCharacter;
  onClose(): void;
}

/**
 * The rated character's gear sets: up to six kept side by side, each slot
 * chosen from every item the character can use, and the sets compared figure
 * by figure and by what each gets at the open spot. An item marked as one the
 * player cannot get is left out of every gear search. The set the game says
 * the character on the tab wears is read, never edited: a copy of it is.
 */
export default function HuntGearDialog({ store, view, data, char, onClose }: HuntGearDialogProps) {
  const { rated, sheets } = view;
  const { active } = rated;
  const set = rated.sets[active] ?? rated.sets[0];
  const gear = activeGear(rated);
  const items = index(data).item;
  // What the game reads off the tab's character is its first set, which a gear change never rewrites.
  const games = rated.self && active === 0;
  const bySlot = useMemo(
    () => candidates(data, char, new Set(rated.excluded), { noLimited: rated.noLimited }),
    [data, char, rated.excluded, rated.noLimited]
  );
  const rows = useMemo(() => compareSets(data, char, sheets), [data, char, sheets]);
  const atSpot = expAtSpot(view);
  const full = rated.sets.length >= HUNT_SAVED_LIMITS.sets;
  const weapon = items.get(gear.weapon ?? 0);
  return (
    <HuntDialog onClose={onClose} title={t('cards.hunting.gear.title')} wide>
      <p className="quiet-note">{t('cards.hunting.gear.intro')}</p>
      <div className="chip-row" role="group">
        {rated.sets.map((one, at) => (
          <button
            aria-pressed={at === active}
            className="chip pick"
            key={`${at}:${one.name}`}
            onClick={() => store.editRated((record) => ({ ...record, active: at }))}
            type="button"
          >
            {one.name}
          </button>
        ))}
        <button
          className="quiet"
          data-action="hunt-copy-set"
          disabled={full}
          onClick={() =>
            store.editRated((record) =>
              withSet(record, t('cards.hunting.gear.setName', { n: record.sets.length + 1 }), gear)
            )
          }
          title={full ? t('cards.hunting.gear.setsFull') : undefined}
          type="button"
        >
          {t('cards.hunting.gear.copy')}
        </button>
      </div>
      {games ? (
        <p className="quiet-note">{t('cards.hunting.gear.gamesSet')}</p>
      ) : (
        <div className="hunt-form-row">
          <label>
            {t('cards.hunting.gear.name')}
            <input
              maxLength={HUNT_SAVED_LIMITS.nameChars}
              onChange={(event) => {
                const name = event.target.value;
                // A set with no name is refused when saved, so an emptied field keeps the last one.
                if (name.trim() === '') return;
                store.editRated((record) => withSetAt(record, active, (was) => ({ ...was, name })));
              }}
              type="text"
              value={set.name}
            />
          </label>
          <button
            className="quiet"
            disabled={active === 0}
            onClick={() => store.editRated((record) => withoutSet(record, active))}
            type="button"
          >
            {t('cards.hunting.gear.delete')}
          </button>
        </div>
      )}
      <div className="hunt-gear-cols">
        <table className="card-table hunt-gear-table">
          <caption className="sr-only">
            {t('cards.hunting.gear.caption', { set: set.name })}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t('cards.hunting.swaps.slot')}</th>
              <th scope="col">{t('cards.hunting.gear.item')}</th>
              <th scope="col">{t('cards.hunting.gear.gives')}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {SLOTS.map((slot) => {
              const worn = items.get(gear[slot.id] ?? 0);
              const held = slot.id === 'offhand' && twoHanded(weapon);
              const list = [...bySlot[slot.id]].sort((a, b) => a.name.localeCompare(b.name));
              if (worn !== undefined && !list.includes(worn)) list.unshift(worn);
              return (
                <tr key={slot.id}>
                  <th scope="row">{slotWord(slot.id)}</th>
                  <td>
                    <select
                      aria-label={slotWord(slot.id)}
                      disabled={held || games}
                      onChange={(event) => store.wear(slot.id, Number(event.target.value) || 0)}
                      value={held ? 0 : (worn?.n ?? 0)}
                    >
                      <option value={0}>
                        {held
                          ? t('cards.hunting.gear.twoHandedHeld')
                          : t('cards.hunting.gear.nothing')}
                      </option>
                      {list.map((item) => (
                        <option key={item.n} value={item.n}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="quiet">{worn !== undefined && !held ? itemSummary(worn) : ''}</td>
                  <td>
                    {worn !== undefined && (
                      <button
                        className="quiet"
                        onClick={() => {
                          store.editRated((record) => ({
                            ...record,
                            excluded: [...new Set([...record.excluded, worn.n])]
                          }));
                          if (!games) store.wear(slot.id, 0);
                        }}
                        title={t('cards.hunting.gear.cantGetHint')}
                        type="button"
                      >
                        {t('cards.hunting.gear.cantGet')}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="hunt-gear-side">
          <table className="card-table hunt-compare">
            <caption className="sr-only">{t('cards.hunting.compare.caption')}</caption>
            <thead>
              <tr>
                <th scope="col" />
                {rated.sets.map((one, at) => (
                  <th
                    data-open={at === active ? 'true' : undefined}
                    key={`${at}:${one.name}`}
                    scope="col"
                  >
                    {one.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {atSpot !== null && (
                <tr>
                  <th scope="row">{t('cards.hunting.compare.expAt', { spot: atSpot.name })}</th>
                  {atSpot.cells.map((exp, at) => (
                    <td className="numeric" key={at}>
                      {exp === null ? UNKNOWN : fmt(exp)}
                    </td>
                  ))}
                </tr>
              )}
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{compareWord(row.id)}</th>
                  {row.cells.map((cell, at) => (
                    <td className="numeric" data-best={cell.best ? 'true' : undefined} key={at}>
                      {cell.text}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <h3>{t('cards.hunting.gear.leftOut')}</h3>
          <div className="chip-row">
            {rated.excluded.length === 0 && (
              <span className="quiet-note">{t('cards.hunting.gear.leftOutNone')}</span>
            )}
            {rated.excluded.map((n) => (
              <button
                className="chip pick"
                key={n}
                onClick={() =>
                  store.editRated((record) => ({
                    ...record,
                    excluded: record.excluded.filter((one) => one !== n)
                  }))
                }
                title={t('cards.hunting.gear.allowAgain')}
                type="button"
              >
                {t('cards.hunting.gear.leftOutChip', {
                  item: items.get(n)?.name ?? t('cards.hunting.gear.itemNumber', { n })
                })}
              </button>
            ))}
          </div>
          <label className="hunt-check">
            <input
              checked={rated.noLimited}
              onChange={(event) =>
                store.editRated((record) => ({ ...record, noLimited: event.target.checked }))
              }
              type="checkbox"
            />
            {t('cards.hunting.gear.noLimited')}
          </label>
        </div>
      </div>
    </HuntDialog>
  );
}
