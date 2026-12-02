/**
 * The client's own mark (`ui.showLogo`), at the head of the character tabs and
 * the size of a character's circle, so on the hidden rail it sits above the
 * circles. Its tooltip carries the name, version, commit and build time, from
 * the same `package.json` and stamp main reports (`appVersion`). A press opens
 * the update panel on what is known now; on a host that does not update itself
 * there is no panel, and the mark is a picture.
 */
import { useUpdateCenter } from '../hooks/useUpdateCenter';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { FULL_VERSION } from '../lib/version';
import { BUILD } from '@shared/build';

const MARK_NAME = t('app.windowTitle');

/** Fixed for the life of the window. */
const MARK_TOOLTIP =
  BUILD.builtAt === null
    ? t('app.markTooltip', { name: MARK_NAME, version: FULL_VERSION })
    : t('app.markTooltipBuilt', {
        name: MARK_NAME,
        version: FULL_VERSION,
        built: new Date(BUILD.builtAt).toLocaleString()
      });

const UPDATES_NAME = t('update.markAria', { name: MARK_NAME });
const UPDATES_TOOLTIP = `${MARK_TOOLTIP}\n${t('update.markHint')}`;

export default function AppMark() {
  const { state, show } = useUpdateCenter();
  if (state === null) {
    return <span className="app-mark" role="img" aria-label={MARK_NAME} title={MARK_TOOLTIP} />;
  }
  return (
    <button
      aria-label={UPDATES_NAME}
      className="app-mark"
      data-update-mark
      onClick={show}
      onMouseDown={keepFocus}
      title={UPDATES_TOOLTIP}
      type="button"
    />
  );
}
