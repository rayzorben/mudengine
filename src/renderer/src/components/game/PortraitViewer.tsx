/**
 * The drawn portrait at full size over the character panel, from a press on
 * the small one (todo 20261019-0931-01): Copy puts it on the clipboard as a
 * PNG, Save writes the file as drawn. Esc or × goes back to the panel. Over
 * the window (`PortraitLightbox`) it can open before a portrait is drawn, and
 * says why in the picture's place.
 */
import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';

import type { IpcApi, SessionId } from '@shared/ipc';
import { PNG_DATA_URL, type PortraitLiving } from '@shared/portrait';
import { errorMessage } from '@shared/values';
import { usePortraitZoom } from '../../hooks/usePortraitZoom';
import { documentOf, viewOf } from '../../lib/dom';
import { caretIsFree } from '../../lib/focus';
import { t } from '../../lib/i18n';
import Icon from '../Icon';
import PortraitStage from './PortraitStage';
import PortraitZoomBar from './PortraitZoomBar';

/**
 * The picture as a PNG `data:` URL, the one type every clipboard takes: a
 * WebP is redrawn on a canvas, since Electron's clipboard image reads no WebP.
 * Null where the window has no canvas to draw on.
 */
async function pngOf(src: string): Promise<string | null> {
  if (src.startsWith(PNG_DATA_URL)) return src;
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (context === null) return null;
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}

/** The drawing, or before one is drawn why not, said in its place with nothing to copy or save. */
type Shown = { src: string; why?: string } | { src: null; why: string };

/** The idle loop played over the drawing, or null, and its clips. */
type Living = { living: PortraitLiving };

function PortraitViewer({
  src,
  why,
  living,
  name,
  api,
  session,
  onClose
}: Shown &
  Living & {
    name: string;
    api: Pick<IpcApi, 'copyImage' | 'savePortrait'>;
    session: SessionId;
    onClose(): void;
  }) {
  const close = useRef<HTMLButtonElement>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const picture = useRef<HTMLImageElement>(null);
  const zoom = usePortraitZoom(stage, picture, src);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => close.current?.focus(), []);
  /*
   * The caret comes back here, so Esc stays this viewer's: the save dialog
   * takes it, and when the window regains focus the client hands it to the
   * game view's layer, whose own Esc closes the whole panel. A frame later,
   * after that hand-back (`App`'s window focus), and only where nothing else
   * holds it (`caretIsFree`).
   */
  const takeBack = useCallback(() => {
    viewOf(close.current).requestAnimationFrame(() => {
      if (caretIsFree(documentOf(close.current).activeElement)) close.current?.focus();
    });
  }, []);
  // The window it is drawn in: the game view may have one of its own (`GameWindow`).
  useEffect(() => {
    const view = viewOf(close.current);
    view.addEventListener('focus', takeBack);
    return () => view.removeEventListener('focus', takeBack);
  }, [takeBack]);

  const copy = (drawn: string): void => {
    pngOf(drawn)
      .then((png) => (png === null ? false : api.copyImage(png)))
      .then(
        (copied) =>
          setSaid(copied ? t('game.sheet.portraitCopied') : t('game.sheet.portraitNotCopied')),
        (error: unknown) =>
          setSaid(t('game.sheet.portraitCopyFailed', { message: errorMessage(error) }))
      )
      .finally(takeBack);
  };
  const save = (): void => {
    api
      .savePortrait(session)
      .then(
        (result) => {
          if (result.kind === 'refused') setSaid(result.error);
          else if (result.kind === 'written' && result.download !== null) {
            setSaid(t('game.sheet.portraitDownloaded'));
          } else if (result.kind === 'written') {
            setSaid(t('game.sheet.portraitSaved', { file: result.file }));
          }
        },
        (error: unknown) =>
          setSaid(t('game.sheet.portraitSaveFailed', { message: errorMessage(error) }))
      )
      .finally(takeBack);
  };
  // Its own Esc, before the game view's closes the whole panel; + − 0 zoom.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (src !== null && zoom.onKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  return (
    <div
      aria-label={t('game.sheet.portraitViewer', { name })}
      className="gv-portrait-viewer"
      aria-modal="true"
      onKeyDown={onKeyDown}
      role="dialog"
      // A press on the picture takes the caret here, where Esc is still heard.
      tabIndex={-1}
    >
      {src === null ? (
        <p className="gv-quiet">{why}</p>
      ) : (
        <PortraitStage
          living={living}
          name={name}
          picture={picture}
          src={src}
          stage={setStage}
          zoom={zoom}
        />
      )}
      <div className="gv-portrait-viewer-bar">
        {said !== null && <span className="gv-quiet">{said}</span>}
        {src !== null && (
          <>
            <PortraitZoomBar zoom={zoom} />
            <button
              aria-label={t('game.sheet.portraitCopy')}
              className="gv-icon-button"
              onClick={() => copy(src)}
              title={t('game.sheet.portraitCopy')}
              type="button"
            >
              <Icon name="copy" />
            </button>
            <button
              aria-label={t('game.sheet.portraitSave')}
              className="gv-icon-button"
              onClick={save}
              title={t('game.sheet.portraitSave')}
              type="button"
            >
              <Icon name="download" />
            </button>
          </>
        )}
        <button
          aria-label={t('game.sheet.portraitClose')}
          className="gv-icon-button"
          onClick={onClose}
          ref={close}
          title={t('game.sheet.portraitClose')}
          type="button"
        >
          ×
        </button>
      </div>
    </div>
  );
}

export default memo(PortraitViewer);
