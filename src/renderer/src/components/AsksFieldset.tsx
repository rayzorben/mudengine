/**
 * What the client asks the realm on its own (`automation.asks`, todo 118), one
 * fieldset for the character form and the options page: how often `i`, `st`,
 * `exp`, `who` and `abil` are asked again and an item a route uses is looked
 * at again, then the switches in the order of those counts: `st` when a buff
 * ends, `stat a`, `abil` each session and `spells`. The switch for the look at
 * a charged item is under Spells › Items That Bless (`ItemUsesField`). Said in
 * the open: a fact never asked stays unknown on the cards.
 */
import ChoiceFields, { type ChoiceRow } from './ChoiceFields';
import { CheckField } from './FormField';
import { t } from '../lib/i18n';
import { normalizeAsks, type AsksConfig } from '@shared/asks';
import type { SettingPath } from '@shared/decisionSettings';

export interface AsksFieldsetProps {
  asks: AsksConfig;
  onChange(asks: AsksConfig): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

type Period =
  | 'inventoryMinutes'
  | 'statsMinutes'
  | 'expMinutes'
  | 'whoMinutes'
  | 'abilitiesMinutes'
  | 'itemUsesMinutes';
type Switch = 'abilities' | 'expTable' | 'spellbook' | 'statsOnBuffEnding' | 'statAll' | 'spawns';

function periods(): ReadonlyArray<ChoiceRow<Period>> {
  return [
    {
      field: 'inventoryMinutes',
      name: 'asks-inventory',
      setting: 'automation.asks.inventoryMinutes',
      label: t('settings.asks.inventory'),
      hint: t('settings.asks.inventoryHint')
    },
    {
      field: 'statsMinutes',
      name: 'asks-stats',
      setting: 'automation.asks.statsMinutes',
      label: t('settings.asks.stats'),
      hint: t('settings.asks.statsHint')
    },
    {
      field: 'expMinutes',
      name: 'asks-exp',
      setting: 'automation.asks.expMinutes',
      label: t('settings.asks.exp'),
      hint: t('settings.asks.expHint')
    },
    {
      field: 'whoMinutes',
      name: 'asks-who',
      setting: 'automation.asks.whoMinutes',
      label: t('settings.asks.who'),
      hint: t('settings.asks.whoHint')
    },
    {
      field: 'abilitiesMinutes',
      name: 'asks-abilities-every',
      setting: 'automation.asks.abilitiesMinutes',
      label: t('settings.asks.abilitiesEvery'),
      hint: t('settings.asks.abilitiesEveryHint')
    },
    {
      field: 'itemUsesMinutes',
      name: 'asks-item-uses-every',
      setting: 'automation.asks.itemUsesMinutes',
      label: t('settings.asks.itemUsesEvery'),
      hint: t('settings.asks.itemUsesEveryHint')
    }
  ];
}

function switches(): ReadonlyArray<{
  field: Switch;
  name: string;
  setting: SettingPath;
  label: string;
  hint: string;
}> {
  return [
    {
      field: 'statsOnBuffEnding',
      name: 'asks-buff-ending',
      setting: 'automation.asks.statsOnBuffEnding',
      label: t('settings.asks.statsOnBuffEnding'),
      hint: t('settings.asks.statsOnBuffEndingHint')
    },
    {
      field: 'statAll',
      name: 'asks-stat-all',
      setting: 'automation.asks.statAll',
      label: t('settings.asks.statAll'),
      hint: t('settings.asks.statAllHint')
    },
    {
      field: 'abilities',
      name: 'asks-abilities',
      setting: 'automation.asks.abilities',
      label: t('settings.asks.abilities'),
      hint: t('settings.asks.abilitiesHint')
    },
    {
      field: 'expTable',
      name: 'asks-exp-table',
      setting: 'automation.asks.expTable',
      label: t('settings.asks.expTable'),
      hint: t('settings.asks.expTableHint')
    },
    {
      field: 'spellbook',
      name: 'asks-spellbook',
      setting: 'automation.asks.spellbook',
      label: t('settings.asks.spellbook'),
      hint: t('settings.asks.spellbookHint')
    },
    {
      field: 'spawns',
      name: 'asks-spawns',
      setting: 'automation.asks.spawns',
      label: t('settings.asks.spawns'),
      hint: t('settings.asks.spawnsHint')
    }
  ];
}

export default function AsksFieldset({
  asks,
  onChange,
  namePrefix
}: AsksFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="statline-asks">
      <legend>{t('settings.asks.legend')}</legend>
      <p className="settings-warn">{t('settings.asks.warning')}</p>
      <ChoiceFields
        namePrefix={namePrefix}
        onChange={(next) => onChange({ ...asks, ...next })}
        read={normalizeAsks}
        rows={periods()}
        values={asks}
      />
      <div className="settings-inline">
        {switches().map((row) => (
          <CheckField
            checked={asks[row.field]}
            hint={row.hint}
            key={row.field}
            label={row.label}
            name={`${namePrefix}${row.name}`}
            setting={row.setting}
            onChange={(value) => onChange({ ...asks, [row.field]: value })}
          />
        ))}
      </div>
    </fieldset>
  );
}
