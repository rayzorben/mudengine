import { useMemo } from 'react';

import Icon from './Icon';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { closedCharacters } from '../lib/roster';

import type { ProfileSummary, SessionId } from '@shared/ipc';

export interface ClosedCharactersProps {
  profiles: readonly ProfileSummary[];
  /** Open a tab for a character that has a file and no tab. */
  onOpen(id: SessionId): Promise<void>;
}

/**
 * The characters with no tab, each a button that opens one again, drawn where
 * the tabs go while no tab is open.
 *
 * With every tab closed the chevron beside *New character* was the only way
 * back and nothing on screen named a character (2026-12-06: a new player
 * closed their one tab and the window had nobody in it).
 */
export default function ClosedCharacters({
  profiles,
  onOpen
}: ClosedCharactersProps): React.JSX.Element | null {
  const closed = useMemo(() => closedCharacters(profiles), [profiles]);
  if (closed.length === 0) return null;

  return (
    <>
      {closed.map((profile) => {
        const label = t('tabs.head.openClosed', { characterName: profile.name });
        return (
          <button
            aria-label={label}
            className="new-character closed-character"
            data-accent={profile.accent}
            data-closed={profile.id}
            key={profile.id}
            onClick={() => void onOpen(profile.id)}
            onMouseDown={keepFocus}
            title={label}
            type="button"
          >
            <Icon name="login" />
            <span className="what">{profile.name}</span>
          </button>
        );
      })}
    </>
  );
}
