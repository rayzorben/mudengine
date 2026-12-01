import { CheckField } from './FormField';
import { useAlwaysUpdate } from '../hooks/useAlwaysUpdate';
import { t } from '../lib/i18n';

/**
 * Always Update on the update panel: the settings page's own field and words,
 * saved as soon as it is pressed, since the panel has no draft to hold it.
 */
export default function UpdateAlways(): React.JSX.Element {
  const { always, refusal, set } = useAlwaysUpdate();
  return (
    <>
      <CheckField
        checked={always}
        hint={t('settings.client.updates.alwaysHint')}
        label={t('settings.client.updates.always')}
        name="update-panel-always"
        onChange={set}
      />
      {refusal !== null && <p className="settings-warn">{refusal}</p>}
    </>
  );
}
