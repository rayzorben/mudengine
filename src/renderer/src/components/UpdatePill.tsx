import { useUpdateCenter } from '../hooks/useUpdateCenter';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { pillFace, type PillFace } from '../lib/update';

function words(face: PillFace): { label: string; tooltip: string } {
  switch (face) {
    case 'available':
      return { label: t('update.available'), tooltip: t('update.availableTooltip') };
    case 'installer':
      return { label: t('update.installer'), tooltip: t('update.installerTooltip') };
    case 'chosen':
      return { label: t('update.atNextStart'), tooltip: t('update.atNextStartTooltip') };
    default: {
      const never: never = face;
      return never;
    }
  }
}

/**
 * The update pill at the head of the tabs, drawn only while a build is
 * offered. It pulses until its panel has been opened for that commit, and
 * sits still once the build is chosen. On the hidden rail only its dot shows
 * in the column, so the name is also its `aria-label` and the tooltip says
 * the rest.
 */
export default function UpdatePill(): React.JSX.Element | null {
  const { state, seen, show } = useUpdateCenter();
  const face = pillFace(state);
  const commit = state?.offered?.commit ?? null;
  if (face === null || commit === null) return null;
  const { label, tooltip } = words(face);

  return (
    <button
      aria-label={label}
      className={face === 'chosen' ? 'chip on update-pill' : 'chip info update-pill'}
      data-pulse={face !== 'chosen' && seen !== commit ? 'true' : undefined}
      data-update-pill={face}
      onClick={show}
      onMouseDown={keepFocus}
      title={tooltip}
      type="button"
    >
      <span aria-hidden="true" className="update-pill-mark">
        <span className="dot" />
      </span>
      <span className="update-pill-label">{label}</span>
    </button>
  );
}
