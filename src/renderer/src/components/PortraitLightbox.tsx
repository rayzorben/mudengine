/**
 * A character's drawn portrait whole over the window, outside the game view:
 * the game view's own viewer (`PortraitViewer`, with Copy and Save) on the
 * scrim. Before a portrait is drawn it says why, as the character panel does.
 * Esc, × or a click on the scrim puts it away.
 */
import { memo } from 'react';

import type { IpcApi, SessionId } from '@shared/ipc';
import { usePortrait } from '../hooks/usePortrait';
import { t } from '../lib/i18n';
import { statusLine } from './game/PortraitHead';
import PortraitViewer from './game/PortraitViewer';

function PortraitLightbox({
  api,
  session,
  name,
  onClose
}: {
  api: Pick<IpcApi, 'portrait' | 'onPortrait' | 'copyImage' | 'savePortrait'>;
  session: SessionId;
  name: string;
  onClose(): void;
}) {
  const portrait = usePortrait(api, session);
  return (
    <div className="gv-root portrait-lightbox" onMouseDown={onClose} role="presentation">
      <div className="portrait-lightbox-frame" onMouseDown={(event) => event.stopPropagation()}>
        <PortraitViewer
          api={api}
          loop={portrait.loop}
          name={name}
          onClose={onClose}
          session={session}
          src={portrait.picture}
          why={statusLine(portrait.status) ?? t('game.sheet.portraitWaiting')}
        />
      </div>
    </div>
  );
}

export default memo(PortraitLightbox);
