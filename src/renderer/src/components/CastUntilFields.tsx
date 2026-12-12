import { useEffect, useState } from 'react';

import Select from './Select';
import { signed } from '../lib/figures';
import { t } from '../lib/i18n';
import { abilityName } from '@shared/abilities';
import {
  reachOf,
  readsAbility,
  rollRange,
  type CastUntil,
  type SpellRolls
} from '@shared/castUntil';

export interface CastUntilFieldsProps {
  /** The row's place in the list, from 1, for the labels. */
  number: number;
  name: string;
  spell: string;
  until: CastUntil;
  /** The row's mana floor, a fraction. */
  minMana: number;
  /** What the realm says the row's spell rolls; undefined where it says nothing. */
  rolls: SpellRolls | undefined;
  /** The character's level; null on the Global page and out of the realm. */
  level: number | null;
  onChange(until: CastUntil): void;
}

function abilityLabel(id: number): string {
  const word = abilityName(id, 'greatermud');
  return word === null ? String(id) : `${word} (${id})`;
}

/**
 * A bless row's Cast Until line: the ability read off the `abil` list, the
 * least it may be, and what that costs. The ability is chosen from what the
 * realm says the spell rolls, and typed as a number where the realm says
 * nothing. With the character's level known, the row draws the spell's range
 * with the share of casts that reach the figure, and says so where none can.
 */
export default function CastUntilFields({
  number,
  name,
  spell,
  until,
  minMana,
  rolls,
  level,
  onChange
}: CastUntilFieldsProps): React.JSX.Element {
  // The text as typed, so a minus sign can be typed before its digits.
  const [typed, setTyped] = useState(String(until.atLeast));
  useEffect(() => {
    setTyped((text) =>
      Number.parseInt(text, 10) === until.atLeast ? text : String(until.atLeast)
    );
  }, [until.atLeast]);

  const offered = rolls?.abilities ?? [];
  const range =
    rolls !== undefined && level !== null && offered.includes(until.ability)
      ? rollRange(rolls.scaling, level)
      : null;
  const reach = range === null ? null : reachOf(range, until.atLeast);
  const casts = reach === null || reach === 0 ? null : 1 / reach;
  const mana = casts === null || rolls?.mana == null ? null : Math.round(casts * rolls.mana);
  // Where the wanted figure sits along the range, as a share of its width.
  const pin =
    range === null || range[1] === range[0]
      ? 0
      : Math.min(1, Math.max(0, (until.atLeast - range[0]) / (range[1] - range[0])));
  const warning = !readsAbility(until)
    ? t('settings.spells.castUntilNoAbility')
    : range !== null && until.atLeast > range[1]
      ? t('settings.spells.castUntilOutOfReach', { spell, most: signed(range[1]) })
      : range !== null && until.atLeast <= range[0]
        ? t('settings.spells.castUntilAlways', { wanted: until.atLeast })
        : minMana === 0
          ? t('settings.spells.castUntilNoFloor')
          : null;

  return (
    <div className="cast-until" data-testid={`${name}-until`}>
      <div className="blessing-line blessing-detail">
        <label>
          <span>{t('settings.spells.castUntilAbility')}</span>
          {offered.length > 0 ? (
            <Select
              ariaLabel={t('settings.spells.castUntilAbilityAria', { number })}
              name={`${name}-until-ability`}
              onChange={(ability) => onChange({ ...until, ability: Number(ability) })}
              options={[
                ...new Set([...offered, ...(until.ability > 0 ? [until.ability] : [])])
              ].map((id) => ({ value: String(id), label: abilityLabel(id) }))}
              value={String(until.ability)}
            />
          ) : (
            <input
              aria-label={t('settings.spells.castUntilAbilityAria', { number })}
              className="number"
              inputMode="numeric"
              name={`${name}-until-ability`}
              onChange={(event) =>
                onChange({
                  ...until,
                  ability: Math.max(0, Number.parseInt(event.target.value, 10) || 0)
                })
              }
              value={until.ability || ''}
            />
          )}
        </label>
        <label>
          <span>{t('settings.spells.castUntilAtLeast')}</span>
          <input
            aria-label={t('settings.spells.castUntilAtLeastAria', { number })}
            className="number"
            inputMode="numeric"
            name={`${name}-until-at-least`}
            onChange={(event) => {
              setTyped(event.target.value);
              const atLeast = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(atLeast)) onChange({ ...until, atLeast });
            }}
            value={typed}
          />
        </label>
      </div>
      {range !== null && level !== null && (
        <>
          <div
            aria-hidden="true"
            className="cast-until-track"
            style={{ '--cast-until-pin': `${pin * 100}%` } as React.CSSProperties}
          >
            <span className="cast-until-pin" />
          </div>
          <p className="cast-until-odds">
            <span>
              {t('settings.spells.castUntilRange', {
                spell,
                low: signed(range[0]),
                high: signed(range[1]),
                level
              })}
            </span>
            {reach !== null && casts !== null && (
              <span>
                {t('settings.spells.castUntilOdds', {
                  chance: Math.round(reach * 100),
                  casts: casts.toFixed(1)
                })}
              </span>
            )}
            {mana !== null && <span>{t('settings.spells.castUntilMana', { mana })}</span>}
          </p>
        </>
      )}
      {warning !== null && <p className="settings-warn cast-until-warn">{warning}</p>}
    </div>
  );
}
