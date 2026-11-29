/**
 * The Statline section on both pages, MegaMUD's own tab: whether the client
 * sets the realm's statline, and what it asks the realm on timers. Neither
 * rewrites anything, so they sit apart from Rewrites. Each page turns a change
 * back into its own draft.
 */
import AsksFieldset from './AsksFieldset';
import { CheckField } from './FormField';
import { t } from '../lib/i18n';
import type { AsksConfig } from '@shared/asks';

export interface StatlineSectionsProps {
  control: boolean;
  onControl(control: boolean): void;
  asks: AsksConfig;
  onAsks(asks: AsksConfig): void;
  /** Put before each field's name, so the two pages' fields keep apart. */
  namePrefix: string;
}

export default function StatlineSections(props: StatlineSectionsProps): React.JSX.Element {
  return (
    <>
      <fieldset className="settings-menus" data-fieldset="statline">
        <legend>{t('settings.statline.legend')}</legend>
        <CheckField
          checked={props.control}
          hint={t('settings.statline.controlHint')}
          label={t('settings.statline.controlLabel')}
          name={`${props.namePrefix}statline-control`}
          setting="automation.statline.control"
          onChange={props.onControl}
        />
        <p className="settings-note">{t('settings.statline.templateNote')}</p>
      </fieldset>
      <AsksFieldset asks={props.asks} namePrefix={props.namePrefix} onChange={props.onAsks} />
    </>
  );
}
