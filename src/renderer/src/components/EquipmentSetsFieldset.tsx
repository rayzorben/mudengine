import { CheckField, NumberField } from './FormField';
import GearSetList from './GearSetList';
import { t } from '../lib/i18n';
import type { GearSet } from '@shared/gear';

export interface EquipmentSetsFieldsetProps {
  /** `automation.gear.enabled`: the player's own sets. */
  enabled: boolean;
  /** `automation.gear.resists`: the armour the room calls for (todo 69). */
  resists: boolean;
  /** `automation.gear.resistMinSaved`, as the page holds it (todo 118). */
  minSaved: number | string;
  sets: readonly GearSet[];
  /** Monster suggestions for a fighting set; the Global page has none. */
  mobs: readonly string[];
  /** Distinguishes the two forms' controls for the harnesses and for labels. */
  namePrefix: string;
  onEnabled(value: boolean): void;
  onResists(value: boolean): void;
  onMinSaved(typed: string): void;
  onSets(sets: GearSet[]): void;
}

/**
 * Gear › Equipment Sets on the character and Global pages: Auto-Gear directly
 * over the sets it puts on, then Wear Resist Gear with the damage a resist
 * swap must save on its own row (ui_cleanup 11, B23).
 */
export default function EquipmentSetsFieldset({
  enabled,
  resists,
  minSaved,
  sets,
  mobs,
  namePrefix,
  onEnabled,
  onResists,
  onMinSaved,
  onSets
}: EquipmentSetsFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="gear">
      <legend>{t('settings.gear.legend')}</legend>
      <p className="settings-note">{t('settings.gear.note')}</p>
      <div className="settings-inline">
        <CheckField
          checked={enabled}
          hint={t('settings.gear.enabledHint')}
          label={t('settings.gear.enabled')}
          name={`${namePrefix}-enabled`}
          setting="automation.gear.enabled"
          onChange={onEnabled}
        />
      </div>
      <GearSetList mobs={mobs} namePrefix={`${namePrefix}-set`} onChange={onSets} sets={sets} />
      <div className="settings-inline">
        <CheckField
          checked={resists}
          hint={t('settings.gear.resistsHint')}
          label={t('settings.gear.resists')}
          name={`${namePrefix}-resists`}
          setting="automation.gear.resists"
          onChange={onResists}
        />
        {resists && (
          <NumberField
            hint={t('settings.gear.resistMinSavedHint')}
            label={t('settings.gear.resistMinSavedLabel')}
            name={`${namePrefix}-resist-min-saved`}
            setting="automation.gear.resistMinSaved"
            onChange={onMinSaved}
            value={String(minSaved)}
          />
        )}
      </div>
    </fieldset>
  );
}
