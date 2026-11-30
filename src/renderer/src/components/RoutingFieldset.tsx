/**
 * What a route pays for what it walks through (todo 118), one fieldset for the
 * character form and the options page. The first row is what makes a route
 * longer: a fight and a lair in steps, a room this character ran from, and how
 * Another way is looked for. The second is paying to get through: a key bought
 * on the way (todo 02), how long a chance way is tried and the most a fare may
 * be (todo 20261024-0804-01). Then the switches for picking up a key the way
 * out needs and taking the realm's `sys go` to a town, and the places a route
 * goes around. The router reads them per request, so each character's own
 * figures price its own routes.
 */
import ChoiceFields, { type ChoiceRow } from './ChoiceFields';
import { CheckField, TextField } from './FormField';
import { t } from '../lib/i18n';
import { joinNames, splitNames } from '@shared/values';
import { movementChoices, type MovementChoices } from '@shared/walkChoices';

type Longer =
  'fightCost' | 'dangerCost' | 'avoidRanFromMinutes' | 'anotherWayPenalty' | 'anotherWayLonger';

type Through = 'buyKeysMaxGold' | 'chanceTries' | 'fareShare';

export interface RoutingFieldsetProps {
  choices: MovementChoices;
  onChoice(patch: Partial<MovementChoices>): void;
  /** `automation.movement.collectKeys`: pick up a key the way out needs. */
  collectKeys: boolean;
  onCollectKeys(checked: boolean): void;
  /** `automation.movement.keepOutOf`: words for the paths and places a route goes round. */
  keepOutOf: readonly string[];
  onKeepOutOf(keepOutOf: string[]): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

function longerRows(): ReadonlyArray<ChoiceRow<Longer>> {
  return [
    {
      field: 'fightCost',
      name: 'fight-cost',
      setting: 'automation.movement.fightCost',
      label: t('settings.movement.fightCost'),
      hint: t('settings.movement.fightCostHint'),
      unit: 'steps'
    },
    {
      field: 'dangerCost',
      name: 'danger-cost',
      setting: 'automation.movement.dangerCost',
      label: t('settings.movement.dangerCost'),
      hint: t('settings.movement.dangerCostHint'),
      unit: 'steps'
    },
    {
      field: 'avoidRanFromMinutes',
      name: 'avoid-ran-from',
      setting: 'automation.movement.avoidRanFromMinutes',
      label: t('settings.movement.avoidRanFrom'),
      hint: t('settings.movement.avoidRanFromHint'),
      unit: 'minutes'
    },
    {
      field: 'anotherWayPenalty',
      name: 'another-way-penalty',
      setting: 'automation.movement.anotherWayPenalty',
      label: t('settings.movement.anotherWayPenalty'),
      hint: t('settings.movement.anotherWayPenaltyHint')
    },
    {
      field: 'anotherWayLonger',
      name: 'another-way-longer',
      setting: 'automation.movement.anotherWayLonger',
      label: t('settings.movement.anotherWayLonger'),
      hint: t('settings.movement.anotherWayLongerHint'),
      share: true,
      unit: 'percentLonger'
    }
  ];
}

function throughRows(): ReadonlyArray<ChoiceRow<Through>> {
  return [
    {
      field: 'buyKeysMaxGold',
      name: 'buy-keys-max-gold',
      setting: 'automation.movement.buyKeysMaxGold',
      label: t('settings.movement.buyKeysMaxGold'),
      hint: t('settings.movement.buyKeysMaxGoldHint'),
      unit: 'gold'
    },
    {
      field: 'chanceTries',
      name: 'chance-tries',
      setting: 'automation.movement.chanceTries',
      label: t('settings.movement.chanceTries'),
      hint: t('settings.movement.chanceTriesHint'),
      unit: 'timesExpected'
    },
    {
      field: 'fareShare',
      name: 'fare-share',
      setting: 'automation.movement.fareShare',
      label: t('settings.movement.fareShare'),
      hint: t('settings.movement.fareShareHint'),
      unit: 'percentOfCash'
    }
  ];
}

export default function RoutingFieldset({
  choices,
  onChoice,
  collectKeys,
  onCollectKeys,
  keepOutOf,
  onKeepOutOf,
  namePrefix
}: RoutingFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="movement-routing">
      <legend>{t('settings.movement.routingLegend')}</legend>
      <ChoiceFields
        namePrefix={namePrefix}
        onChange={onChoice}
        read={movementChoices}
        rows={longerRows()}
        values={choices}
      />
      {/* The key limit beside its switch, then the other costs of getting through. */}
      <div className="settings-inline">
        <CheckField
          checked={choices.buyKeys}
          hint={t('settings.movement.buyKeysHint')}
          label={t('settings.movement.buyKeys')}
          name={`${namePrefix}buy-keys`}
          setting="automation.movement.buyKeys"
          onChange={(checked) => onChoice({ buyKeys: checked })}
        />
        <ChoiceFields
          bare
          namePrefix={namePrefix}
          onChange={onChoice}
          read={movementChoices}
          rows={throughRows()}
          values={choices}
        />
      </div>
      <CheckField
        checked={choices.sysGo}
        hint={t('settings.movement.sysGoHint')}
        label={t('settings.movement.sysGo')}
        name={`${namePrefix}sys-go`}
        setting="automation.movement.sysGo"
        onChange={(checked) => onChoice({ sysGo: checked })}
      />
      <CheckField
        checked={collectKeys}
        hint={t('settings.movement.collectKeysHint')}
        label={t('settings.movement.collectKeys')}
        name={`${namePrefix}collect-keys`}
        setting="automation.movement.collectKeys"
        onChange={onCollectKeys}
      />
      <TextField
        hint={t('settings.movement.keepOutOfHint')}
        label={t('settings.movement.keepOutOf')}
        name={`${namePrefix}keep-out-of`}
        setting="automation.movement.keepOutOf"
        onChange={(typed) => onKeepOutOf(splitNames(typed))}
        placeholder={t('settings.movement.keepOutOfPlaceholder')}
        value={joinNames(keepOutOf)}
        wide
      />
    </fieldset>
  );
}
