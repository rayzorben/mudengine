/**
 * The character as the phone names it: portrait, name and room, with its
 * level on the portrait where there is room for it. Tapping it opens the
 * character switcher. The banner on Watch and the slim header elsewhere both
 * draw this; the room line goes while a keyboard is up.
 */
import { memo } from 'react';

import type { CharacterState } from '@shared/character';
import type { IpcApi, SessionId } from '@shared/ipc';
import { t } from '../../lib/i18n';
import CharacterBadge from '../CharacterBadge';

export interface PhoneMeProps {
  api: Pick<IpcApi, 'portrait' | 'onPortrait'>;
  session: SessionId;
  character: CharacterState;
  /** The level on the portrait, for the banner. */
  level: boolean;
  compact: boolean;
  onPick(): void;
}

function PhoneMe({ api, session, character, level, compact, onPick }: PhoneMeProps) {
  const known = character.progress.level;
  return (
    <button
      aria-haspopup="true"
      className="phone-me"
      onClick={onPick}
      title={t('phone.pick')}
      type="button"
    >
      <span className="phone-portrait">
        <CharacterBadge
          api={api}
          className={character.className}
          name={character.name ?? '?'}
          race={character.race}
          session={session}
        />
        {level && known !== null && <b>{known}</b>}
      </span>
      <span className="phone-me-text">
        <b>{character.name ?? t('phone.noName')}</b>
        {!compact && <small>{character.room.name ?? t('phone.noRoom')}</small>}
      </span>
    </button>
  );
}

export default memo(PhoneMe);
