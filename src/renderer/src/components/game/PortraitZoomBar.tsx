/**
 * The portrait viewer's zoom buttons: out, how close, in, and back to the
 * whole picture. `aria-disabled` rather than `disabled` at a bound, so the
 * caret stays on the button and the viewer's Esc is still heard.
 */
import type { PortraitZoomSteps } from '../../hooks/usePortraitZoom';
import { t } from '../../lib/i18n';
import { isWhole, percentOf } from '../../lib/portraitZoom';
import Icon from '../Icon';

export default function PortraitZoomBar({ zoom }: { zoom: PortraitZoomSteps }) {
  return (
    <div aria-label={t('game.sheet.portraitZoom')} className="gv-portrait-zoom" role="group">
      <button
        aria-disabled={!zoom.can(-1)}
        aria-label={t('game.sheet.portraitZoomOut')}
        className="gv-icon-button"
        onClick={() => zoom.step(-1)}
        title={t('game.sheet.portraitZoomOut')}
        type="button"
      >
        <Icon name="minus" />
      </button>
      <output className="gv-portrait-zoom-level">
        {t('game.sheet.portraitZoomLevel', { percent: percentOf(zoom.view) })}
      </output>
      <button
        aria-disabled={!zoom.can(1)}
        aria-label={t('game.sheet.portraitZoomIn')}
        className="gv-icon-button"
        onClick={() => zoom.step(1)}
        title={t('game.sheet.portraitZoomIn')}
        type="button"
      >
        <Icon name="plus" />
      </button>
      <button
        aria-disabled={isWhole(zoom.view)}
        aria-label={t('game.sheet.portraitWhole')}
        className="gv-icon-button"
        onClick={zoom.whole}
        title={t('game.sheet.portraitWhole')}
        type="button"
      >
        <Icon name="reset" />
      </button>
    </div>
  );
}
