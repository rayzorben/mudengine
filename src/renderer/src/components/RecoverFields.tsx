import { CheckField, NumberField } from './FormField';
import { t } from '../lib/i18n';

/** The corpse row both pages draw: the walk back, putting the gear on, the hold. */
export interface CorpseSwitches {
  recoverGear: boolean;
  reequipOnRecover: boolean;
  gearLockHours: string;
  takeDeathPile: boolean;
}

/** The two bounds on the walk back, drawn on the character page. */
export interface RecoverBounds {
  recoverGearFloor: string;
  recoverGearTries: string;
}

/** What the character does about its gear after a death, as the form holds it. */
export type RecoverSwitches = CorpseSwitches & RecoverBounds;

export interface RecoverFieldsProps {
  value: CorpseSwitches;
  onChange(patch: Partial<RecoverSwitches>): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  namePrefix: string;
  /** The walk back's bounds, where the page offers them. */
  bounds?: RecoverBounds;
}

/**
 * The gear after a death, inside Recovering Your Corpse on both pages: one row
 * of the walk back, putting the gear on after `recover corpse`, how long a
 * death holds the saved gear and picking the death pile back up, then the walk
 * back's two bounds where the page draws them.
 */
export default function RecoverFields({
  value,
  onChange,
  namePrefix,
  bounds
}: RecoverFieldsProps): React.JSX.Element {
  return (
    <>
      <div className="settings-inline">
        <CheckField
          checked={value.recoverGear}
          hint={t('settings.movement.recoverGearHint')}
          label={t('settings.movement.recoverGear')}
          name={`${namePrefix}recover-gear`}
          setting="automation.movement.recoverGear"
          onChange={(checked) => onChange({ recoverGear: checked })}
        />
        <CheckField
          checked={value.reequipOnRecover}
          hint={t('settings.movement.reequipOnRecoverHint')}
          label={t('settings.movement.reequipOnRecover')}
          name={`${namePrefix}reequip-on-recover`}
          setting="automation.movement.reequipOnRecover"
          onChange={(checked) => onChange({ reequipOnRecover: checked })}
        />
        <NumberField
          hint={t('settings.movement.gearLockHoursHint')}
          label={t('settings.movement.gearLockHoursLabel')}
          name={`${namePrefix}gear-lock-hours`}
          setting="automation.movement.gearLockHours"
          unit="hours"
          onChange={(hours) => onChange({ gearLockHours: hours })}
          value={value.gearLockHours}
        />
        <CheckField
          checked={value.takeDeathPile}
          hint={t('settings.movement.takeDeathPileHint')}
          label={t('settings.movement.takeDeathPile')}
          name={`${namePrefix}take-death-pile`}
          setting="automation.movement.takeDeathPile"
          onChange={(checked) => onChange({ takeDeathPile: checked })}
        />
      </div>
      {/*
        The bounds, drawn only where the switch is on: two numbers limiting a
        feature nobody has turned on are two controls that do nothing (todo 21).
      */}
      {bounds !== undefined && value.recoverGear && (
        <div className="settings-inline">
          <NumberField
            hint={t('settings.movement.recoverGearFloorHint')}
            label={t('settings.movement.recoverGearFloorLabel')}
            name={`${namePrefix}recover-gear-floor`}
            setting="automation.movement.recoverGearFloor"
            unit="lives"
            onChange={(floor) => onChange({ recoverGearFloor: floor })}
            value={bounds.recoverGearFloor}
          />
          <NumberField
            hint={t('settings.movement.recoverGearTriesHint')}
            label={t('settings.movement.recoverGearTriesLabel')}
            name={`${namePrefix}recover-gear-tries`}
            setting="automation.movement.recoverGearTries"
            unit="tries"
            onChange={(tries) => onChange({ recoverGearTries: tries })}
            value={bounds.recoverGearTries}
          />
        </div>
      )}
    </>
  );
}
