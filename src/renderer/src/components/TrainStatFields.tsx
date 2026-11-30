import { CheckField, NumberField, SelectField } from './FormField';
import { t } from '../lib/i18n';
import type { TrainPick } from '@shared/config';
import { TRAINED_ATTRIBUTES, type TrainedAttribute } from '@shared/training';

export interface TrainStatFieldsProps {
  /** The stem each field's name is built from: `train` or `global-train`. */
  name: string;
  /** Auto-Train Stats, `automation.train.stats`. */
  stats: boolean;
  onStats(value: boolean): void;
  pick: TrainPick;
  onPick(pick: TrainPick): void;
  wanted: Readonly<Record<TrainedAttribute, string | number>>;
  onWanted(attribute: TrainedAttribute, value: string): void;
  /** `automation.train.statHorizon`, as the page holds it. */
  horizon: string | number;
  onHorizon(typed: string): void;
}

/** Each stat's label, one literal key apiece (`i18n-coverage.test.ts` reads literals). */
function label(attribute: TrainedAttribute): string {
  switch (attribute) {
    case 'strength':
      return t('settings.train.strength');
    case 'intellect':
      return t('settings.train.intellect');
    case 'willpower':
      return t('settings.train.willpower');
    case 'agility':
      return t('settings.train.agility');
    case 'health':
      return t('settings.train.health');
    case 'charm':
      return t('settings.train.charm');
    default: {
      const never: never = attribute;
      return never;
    }
  }
}

/**
 * The six stats in two rows of three, in the order MajorMUD's stat screen
 * lists them (ui_cleanup 11, F4): six do not fit one row at every width.
 */
const STAT_ROWS: readonly (readonly TrainedAttribute[])[] = [
  TRAINED_ATTRIBUTES.slice(0, 3),
  TRAINED_ATTRIBUTES.slice(3)
];

/**
 * Auto-Train Stats, how character points are spent (`automation.train.pick`,
 * todo 83), how far ahead the exp rate weighs them, and the six figures
 * `wanted` aims at, as both the character's form and the Global page draw
 * them. The figures are shown only where they are what is spent on.
 */
export default function TrainStatFields({
  name,
  stats,
  onStats,
  pick,
  onPick,
  wanted,
  onWanted,
  horizon,
  onHorizon
}: TrainStatFieldsProps): React.JSX.Element {
  return (
    <>
      <div className="settings-inline">
        <CheckField
          checked={stats}
          hint={t('settings.train.statsHint')}
          label={t('settings.train.stats')}
          name={`${name}-stats`}
          setting="automation.train.stats"
          onChange={onStats}
        />
        <SelectField
          hint={t('settings.train.pickHint')}
          label={t('settings.train.pick')}
          name={`${name}-pick`}
          setting="automation.train.pick"
          onChange={(value) => onPick(value === 'wanted' ? 'wanted' : 'exp')}
          options={[
            { value: 'exp', label: t('settings.train.pickExp') },
            { value: 'wanted', label: t('settings.train.pickWanted') }
          ]}
          value={pick}
          wide="pair"
        />
        {pick === 'exp' && (
          <NumberField
            hint={t('settings.train.statHorizonHint')}
            label={t('settings.train.statHorizon')}
            name={`${name}-stat-horizon`}
            setting="automation.train.statHorizon"
            onChange={onHorizon}
            value={horizon}
          />
        )}
      </div>
      {pick === 'wanted' && (
        <>
          <p className="settings-note">{t('settings.train.wantedNote')}</p>
          {STAT_ROWS.map((row) => (
            <div className="settings-inline" key={row[0]}>
              {row.map((attribute) => (
                <NumberField
                  key={attribute}
                  label={label(attribute)}
                  name={`${name}-${attribute}`}
                  setting="automation.train.wanted"
                  onChange={(value) => onWanted(attribute, value)}
                  value={wanted[attribute]}
                />
              ))}
            </div>
          ))}
        </>
      )}
    </>
  );
}
