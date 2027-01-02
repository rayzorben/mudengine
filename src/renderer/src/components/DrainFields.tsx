/**
 * Drain when hurt (todo 841), one set of fields for the character form and the
 * options page, as `HealFields` is: the single-target and room drain spells
 * and the pair of health figures that start and stop them. Each value is as
 * the page holds it, a percent for a threshold. The pickers offer only the
 * spells the realm says drain (`usedFor`).
 */
import { useMemo } from 'react';
import type { VitalThresholds } from '@shared/character';
import type { SpellOption } from '@shared/ipc';
import type { SettingPath } from '@shared/decisionSettings';
import { NumberField } from './FormField';
import SpellField, { usedFor } from './SpellPicker';
import { barOf, figureOf } from '../lib/form';
import { t } from '../lib/i18n';

export type DrainText = 'drain' | 'areaDrain';
export type DrainThreshold = 'drainBelow' | 'drainTo';
export type DrainField = DrainText | DrainThreshold;

export interface DrainFieldsProps {
  values: Readonly<Record<DrainText, string> & Record<DrainThreshold, number | string>>;
  onChange(field: DrainField, value: string): void;
  /** The spells the pickers choose from: the character's book, or the realm's. */
  spells: readonly SpellOption[];
  /** The health bands the thresholds' bars are drawn against. */
  bands: VitalThresholds;
  /** The character's maximum, for the figure beside a threshold; absent on the options page. */
  hpMax?: number | null;
  /** Prefixed to each field's name, so the two pages' fields stay apart. */
  namePrefix: string;
}

/** Whether a field holds a spell name, where the others hold a share of health. */
export function isDrainText(field: DrainField): field is DrainText {
  return field === 'drain' || field === 'areaDrain';
}

export default function DrainFields({
  values,
  onChange,
  spells,
  bands,
  hpMax,
  namePrefix
}: DrainFieldsProps): React.JSX.Element {
  const drains = useMemo(() => usedFor(spells, 'drains'), [spells]);
  const threshold = ({
    field,
    name,
    label,
    hint,
    setting
  }: {
    field: DrainThreshold;
    name: string;
    label: string;
    hint: string;
    setting: SettingPath;
  }) => {
    const typed = Number.parseInt(String(values[field]), 10) || 0;
    return (
      <NumberField
        hint={hint}
        label={label}
        name={`${namePrefix}${name}`}
        setting={setting}
        bar={barOf(typed, bands)}
        {...(hpMax === undefined ? {} : { figure: figureOf(typed, hpMax) })}
        onChange={(value) => onChange(field, value)}
        value={values[field]}
      />
    );
  };
  return (
    <fieldset className="settings-menus" data-fieldset="spells-drain">
      <legend>{t('settings.spells.drainLegend')}</legend>
      <p className="settings-note">{t('settings.spells.drainNote')}</p>
      <div className="settings-inline">
        <SpellField
          hint={t('settings.spells.drainHint')}
          label={t('settings.spells.drainLabel')}
          name={`${namePrefix}drain`}
          setting="automation.spells.drain"
          onChange={(value) => onChange('drain', value)}
          spells={drains}
          value={values.drain}
        />
        <SpellField
          hint={t('settings.spells.areaDrainHint')}
          label={t('settings.spells.areaDrainLabel')}
          name={`${namePrefix}area-drain`}
          setting="automation.spells.areaDrain"
          onChange={(value) => onChange('areaDrain', value)}
          spells={drains}
          value={values.areaDrain}
        />
        {threshold({
          field: 'drainBelow',
          name: 'drain-below',
          label: t('settings.spells.drainBelowLabel'),
          hint: t('settings.spells.drainBelowHint'),
          setting: 'automation.spells.drainBelow'
        })}
        {threshold({
          field: 'drainTo',
          name: 'drain-to',
          label: t('settings.spells.drainToLabel'),
          hint: t('settings.spells.drainToHint'),
          setting: 'automation.spells.drainTo'
        })}
      </div>
    </fieldset>
  );
}
