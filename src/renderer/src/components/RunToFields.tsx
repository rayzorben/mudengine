/**
 * Where Auto-Run goes (`automation.safety.retreat.strategy`) and the safe room
 * beside it when that is the answer, drawn the same on the character and
 * Global pages inside their Auto-Run fieldset.
 */
import { SelectField, TextField } from './FormField';
import { RETREAT_OPTIONS } from '../lib/form';
import { t } from '../lib/i18n';
import { RETREAT_STRATEGIES, type RetreatStrategy } from '@shared/safety';

export interface RunToFieldsProps {
  /** The strategy as the form holds it. */
  strategy: string;
  safeHavenRoom: string;
  onStrategy(strategy: RetreatStrategy): void;
  onSafeHavenRoom(room: string): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function RunToFields({
  strategy,
  safeHavenRoom,
  onStrategy,
  onSafeHavenRoom,
  namePrefix
}: RunToFieldsProps): React.JSX.Element {
  return (
    <>
      <SelectField
        hint={t('settings.health.retreatStrategyHint')}
        label={t('settings.health.retreatStrategyLabel')}
        name={`${namePrefix}retreat-strategy`}
        setting="automation.safety.retreat.strategy"
        onChange={(value) =>
          onStrategy(RETREAT_STRATEGIES.find((known) => known === value) ?? 'step-back')
        }
        options={RETREAT_OPTIONS()}
        value={strategy}
      />
      {strategy === 'safe-haven' && (
        <TextField
          hint={t('settings.health.safeHavenHint')}
          label={t('settings.health.safeHavenLabel')}
          name={`${namePrefix}retreat-haven`}
          setting="automation.safety.retreat.safeHavenRoom"
          onChange={onSafeHavenRoom}
          placeholder={t('settings.health.safeHavenPlaceholder')}
          spellCheck={false}
          value={safeHavenRoom}
        />
      )}
    </>
  );
}
