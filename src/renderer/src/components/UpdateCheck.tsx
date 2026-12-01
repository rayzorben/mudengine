import { useUpdateCenter } from '../hooks/useUpdateCenter';
import { t } from '../lib/i18n';
import { checkedLine, offeredLine } from '../lib/update';

/**
 * Check for Updates on the settings page, with what the last check found
 * beside it. The answer opens the update panel over the page. Absent on a
 * host that does not update itself.
 */
export default function UpdateCheck(): React.JSX.Element | null {
  const { state, checkFromSettings } = useUpdateCenter();
  if (state === null || checkFromSettings === null) return null;
  return (
    <div className="update-check">
      {/* Never disabled: a disabled button drops the caret the panel hands back to. */}
      <button
        aria-busy={state.checking}
        className="quiet"
        data-update-check
        onClick={state.checking ? undefined : checkFromSettings}
        type="button"
      >
        {state.checking ? t('update.checking') : t('update.check')}
      </button>
      <p className={state.problem === null ? 'settings-note' : 'settings-warn'} data-update-result>
        {state.problem ??
          (state.offered === null ? checkedLine(state.checkedAt) : offeredLine(state.offered))}
      </p>
    </div>
  );
}
