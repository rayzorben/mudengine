/**
 * The rest and meditate settings, one set of fields for the character form
 * and the options page (todo 825), in three rows: the HP and mana pairs; the
 * trap floor beside resting next door to a lair and its regen time, both
 * about where it is safe to rest; then the meditate switches and the spell
 * cast before a rest (todo 60). Each value is as the page holds it; the page
 * turns a change back into its own draft. Where a maximum is known the figure
 * it means is drawn beside the field, and on the character page a sentence
 * says which way Use Meditate goes for this character.
 */
import { CheckField, NumberField } from './FormField';
import SpellField from './SpellPicker';
import { barOf, figureOf } from '../lib/form';
import { t } from '../lib/i18n';
import { meditateSays } from '../lib/liveSheet';
import type { VitalThresholds } from '@shared/character';
import type { SpellOption } from '@shared/ipc';
import type { SettingPath } from '@shared/decisionSettings';

export type RestField = 'restBelow' | 'restTo' | 'restBeforeTraps' | 'restBelowMana' | 'restToMana';

export type RestCheck = 'restNextDoor' | 'useMeditate' | 'meditateFirst';

export interface RestFieldsProps {
  /**
   * The figures, the spell cast before a rest (`restSpell`) and how soon a
   * lair refills for Rest Next Door (`restNextDoorMinutes`).
   */
  values: Readonly<
    Record<RestField | 'restNextDoorMinutes', number | string> & { restSpell: string }
  >;
  onChange(field: RestField | 'restSpell' | 'restNextDoorMinutes', value: string): void;
  checks: Readonly<Record<RestCheck, boolean>>;
  onCheck(field: RestCheck, value: boolean): void;
  /** The meter bands the bars are drawn against. */
  bands: { hp: VitalThresholds; mana: VitalThresholds };
  /** The character's maxima, for the figure beside a field; absent on the options page. */
  maxima?: { hpMax: number | null; manaMax: number | null };
  /**
   * Whether an `abil` list shows Meditate, for the sentence under Use
   * Meditate (todo 50); absent on the options page, which has no character.
   */
  meditate?: boolean | null;
  /** Prefixed to each field's name, so the two pages' fields stay apart. */
  namePrefix: string;
  /** The spells offered for the one cast before a rest. */
  spells: readonly SpellOption[];
}

interface Row {
  mana: boolean;
  name: string;
  label: string;
  hint: string;
  setting: SettingPath;
}

function rows(): Readonly<Record<RestField, Row>> {
  return {
    restBelow: {
      mana: false,
      name: 'rest-below',
      setting: 'automation.health.restBelow',
      label: t('settings.health.restBelowLabel'),
      hint: t('settings.health.restBelowHint')
    },
    restTo: {
      mana: false,
      name: 'rest-to',
      setting: 'automation.health.restTo',
      label: t('settings.health.restToLabel'),
      hint: t('settings.health.restToHint')
    },
    restBeforeTraps: {
      mana: false,
      name: 'rest-before-traps',
      setting: 'automation.health.restBeforeTraps',
      label: t('settings.health.restBeforeTrapsLabel'),
      hint: t('settings.health.restBeforeTrapsHint')
    },
    restBelowMana: {
      mana: true,
      name: 'rest-mana-below',
      setting: 'automation.health.restBelowMana',
      label: t('settings.health.restBelowManaLabel'),
      hint: t('settings.health.restBelowManaHint')
    },
    restToMana: {
      mana: true,
      name: 'rest-mana-to',
      setting: 'automation.health.restToMana',
      label: t('settings.health.restToManaLabel'),
      hint: t('settings.health.restToManaHint')
    }
  };
}

function checks(): Readonly<Record<RestCheck, Omit<Row, 'mana'>>> {
  return {
    restNextDoor: {
      name: 'rest-next-door',
      setting: 'automation.health.restNextDoor',
      label: t('settings.health.restNextDoor'),
      hint: t('settings.health.restNextDoorHint')
    },
    useMeditate: {
      name: 'use-meditate',
      setting: 'automation.health.useMeditate',
      label: t('settings.health.useMeditate'),
      hint: t('settings.health.useMeditateHint')
    },
    meditateFirst: {
      name: 'meditate-first',
      setting: 'automation.health.meditateFirst',
      label: t('settings.health.meditateFirst'),
      hint: t('settings.health.meditateFirstHint')
    }
  };
}

/** The HP pair beside the mana pair, as MegaMUD's Rest if below and Rest max. read. */
const PAIRS: readonly RestField[] = ['restBelow', 'restTo', 'restBelowMana', 'restToMana'];

export default function RestFields({
  values,
  onChange,
  checks: checked,
  onCheck,
  bands,
  maxima,
  meditate,
  namePrefix,
  spells
}: RestFieldsProps): React.JSX.Element {
  const row = rows();
  const check = checks();
  const figure = (field: RestField): React.JSX.Element => {
    const { mana, name, hint, label, setting } = row[field];
    const typed = Number.parseInt(String(values[field]), 10) || 0;
    const max = mana ? maxima?.manaMax : maxima?.hpMax;
    return (
      <NumberField
        key={field}
        hint={hint}
        label={label}
        name={`${namePrefix}${name}`}
        setting={setting}
        bar={barOf(typed, mana ? bands.mana : bands.hp)}
        {...(maxima === undefined ? {} : { figure: figureOf(typed, max ?? null) })}
        onChange={(value) => onChange(field, value)}
        value={values[field]}
      />
    );
  };
  const box = (field: RestCheck): React.JSX.Element => {
    const { name, hint, label, setting } = check[field];
    return (
      <CheckField
        checked={checked[field]}
        hint={hint}
        label={label}
        name={`${namePrefix}${name}`}
        setting={setting}
        onChange={(value) => onCheck(field, value)}
      />
    );
  };
  return (
    <>
      <div className="settings-inline">{PAIRS.map(figure)}</div>
      <div className="settings-inline">
        {figure('restBeforeTraps')}
        {box('restNextDoor')}
        {/* Rest Next Door discloses the regen time it is judged on (todo 118). */}
        {checked.restNextDoor && (
          <NumberField
            hint={t('settings.health.restNextDoorMinutesHint')}
            label={t('settings.health.restNextDoorMinutes')}
            name={`${namePrefix}rest-next-door-minutes`}
            setting="automation.health.restNextDoorMinutes"
            onChange={(value) => onChange('restNextDoorMinutes', value)}
            unit="minutes"
            value={values.restNextDoorMinutes}
          />
        )}
      </div>
      <div className="settings-inline">
        {box('useMeditate')}
        {box('meditateFirst')}
        <SpellField
          hint={t('settings.health.restSpellHint')}
          label={t('settings.health.restSpell')}
          name={`${namePrefix}rest-spell`}
          setting="automation.health.restSpell"
          onChange={(value) => onChange('restSpell', value)}
          spells={spells}
          value={values.restSpell}
        />
      </div>
      {meditate !== undefined && checked.useMeditate && (
        <p className="settings-note">{meditateSays(meditate)}</p>
      )}
    </>
  );
}
