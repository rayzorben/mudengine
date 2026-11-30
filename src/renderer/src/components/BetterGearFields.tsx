import { CheckField, NumberField } from './FormField';

import { t } from '../lib/i18n';
import {
  GEAR_WEIGHT_FIELDS,
  asGearWeights,
  type GearWeightField,
  type GearWeights
} from '@shared/gearWeighing';

/** Each weight's label (the realm's ability name) and its one sentence. */
function wordsOf(): Readonly<Record<GearWeightField, { label: string; hint: string }>> {
  return {
    damageResist: {
      label: t('settings.gear.weightDamageResistLabel'),
      hint: t('settings.gear.weightDamageResistHint')
    },
    protectionEvil: {
      label: t('settings.gear.weightProtectionEvilLabel'),
      hint: t('settings.gear.weightProtectionEvilHint')
    },
    protectionGood: {
      label: t('settings.gear.weightProtectionGoodLabel'),
      hint: t('settings.gear.weightProtectionGoodHint')
    },
    maxDamage: {
      label: t('settings.gear.weightMaxDamageLabel'),
      hint: t('settings.gear.weightMaxDamageHint')
    },
    accuracy: {
      label: t('settings.gear.weightAccuracyLabel'),
      hint: t('settings.gear.weightAccuracyHint')
    },
    maxHp: {
      label: t('settings.gear.weightMaxHpLabel'),
      hint: t('settings.gear.weightMaxHpHint')
    },
    hpRegen: {
      label: t('settings.gear.weightHpRegenLabel'),
      hint: t('settings.gear.weightHpRegenHint')
    },
    maxMana: {
      label: t('settings.gear.weightMaxManaLabel'),
      hint: t('settings.gear.weightMaxManaHint')
    },
    manaRegen: {
      label: t('settings.gear.weightManaRegenLabel'),
      hint: t('settings.gear.weightManaRegenHint')
    },
    stealth: {
      label: t('settings.gear.weightStealthLabel'),
      hint: t('settings.gear.weightStealthHint')
    },
    shockShield: {
      label: t('settings.gear.weightShockShieldLabel'),
      hint: t('settings.gear.weightShockShieldHint')
    }
  };
}

/**
 * Where each weight is drawn (ui_cleanup 11, B25): the defences on the first
 * row, what adds to the character on the second, Stealth on its own. A record
 * over every field, so a new weight does not compile until it has a place.
 */
const WEIGHT_PLACE: Readonly<Record<GearWeightField, { row: number; at: number }>> = {
  damageResist: { row: 0, at: 0 },
  protectionEvil: { row: 0, at: 1 },
  protectionGood: { row: 0, at: 2 },
  shockShield: { row: 0, at: 3 },
  accuracy: { row: 0, at: 4 },
  maxDamage: { row: 1, at: 0 },
  maxHp: { row: 1, at: 1 },
  hpRegen: { row: 1, at: 2 },
  maxMana: { row: 1, at: 3 },
  manaRegen: { row: 1, at: 4 },
  stealth: { row: 2, at: 0 }
};

/** The weights in their rows, each row in its order. */
const WEIGHT_ROWS: readonly (readonly GearWeightField[])[] = [0, 1, 2].map((row) =>
  GEAR_WEIGHT_FIELDS.filter((field) => WEIGHT_PLACE[field].row === row).sort(
    (a, b) => WEIGHT_PLACE[a].at - WEIGHT_PLACE[b].at
  )
);

export interface BetterGearFieldsProps {
  /** `automation.loot.upgrades`, Auto-Get Better Gear. */
  upgrades: boolean;
  weights: GearWeights;
  /** Prefix for every control name, as each page spells it (`gear`, `global-gear`). */
  namePrefix: string;
  onUpgrades(upgrades: boolean): void;
  onWeights(weights: GearWeights): void;
  /** `automation.gear.offersPerSlot`: how many better items the Gear card lists a slot. */
  perSlot: string | number;
  onPerSlot(typed: string): void;
}

/**
 * Auto-Get Better Gear and the gear weights (`automation.loot.upgrades`,
 * `automation.loot.gearWeights`, todo 117): whether floor gear is taken and
 * worn, what one point of each ability is worth in AC wherever gear is
 * ranked, and how many better items the Gear card offers a slot
 * (`automation.gear.offersPerSlot`). In the Gear section of both pages (the
 * user, 2026-10-12), though the keys stay in the loot block they always had.
 */
export default function BetterGearFields({
  upgrades,
  weights,
  namePrefix,
  onUpgrades,
  onWeights,
  perSlot,
  onPerSlot
}: BetterGearFieldsProps): React.JSX.Element {
  const words = wordsOf();
  return (
    <fieldset className="settings-menus" data-fieldset="gear-better">
      <legend>{t('settings.gear.betterLegend')}</legend>
      <div className="settings-inline">
        <CheckField
          checked={upgrades}
          hint={t('settings.gear.upgradesHint')}
          label={t('settings.gear.upgradesLabel')}
          name={`${namePrefix}-upgrades`}
          setting="automation.loot.upgrades"
          onChange={onUpgrades}
        />
        <NumberField
          hint={t('settings.gear.perSlotHint')}
          label={t('settings.gear.perSlot')}
          name={`${namePrefix}-per-slot`}
          setting="automation.gear.offersPerSlot"
          onChange={onPerSlot}
          value={perSlot}
        />
      </div>
      <p className="settings-note">{t('settings.gear.betterNote')}</p>
      {WEIGHT_ROWS.map((row) => (
        <div className="settings-inline" key={row[0]}>
          {row.map((field) => (
            <NumberField
              hint={words[field].hint}
              key={field}
              label={words[field].label}
              name={`${namePrefix}-weight-${field}`}
              setting="automation.loot.gearWeights"
              onChange={(value) =>
                onWeights(
                  asGearWeights({ ...weights, [field]: Number.parseInt(value, 10) || 0 }, weights)
                )
              }
              value={String(weights[field])}
            />
          ))}
        </div>
      ))}
    </fieldset>
  );
}
