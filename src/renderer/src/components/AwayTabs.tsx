/**
 * The characters in a window of their own, on the main window's rail below
 * its own tabs (2026-12-21): pressed, the character's window comes forward;
 * its key moves the character back to a tab here. The session never moves
 * (`mudengine-session` › *Ownership is not attachment*).
 */
import { memo } from 'react';

import CharacterBadge, { type PortraitApi } from './CharacterBadge';
import Icon from './Icon';
import { SideTabFace, SideTabText } from './SideTab';
import type { TabPlaces } from '../hooks/useTabPlaces';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { sideCharacter } from '../lib/sideCharacter';
import type { CharacterState } from '@shared/character';
import type { SessionId } from '@shared/ipc';

interface AwayTabsProps {
  api: PortraitApi;
  places: TabPlaces;
  stacked: boolean;
  /** Each session's state, as the rail holds it, for the circle's picture. */
  views: Readonly<Record<SessionId, { readonly character: CharacterState } | undefined>>;
}

function AwayTabs({ api, places, stacked, views }: AwayTabsProps) {
  const { away, refused } = places;
  if (away.length === 0 && refused === null) return null;
  return (
    <>
      {away.length > 0 && (
        <div className="remote-tabs-head away-tabs-head" role="presentation">
          <Icon name="popout" size={12} />
          {stacked && <span>{t('tabs.place.awayHeading')}</span>}
        </div>
      )}
      {away.map((profile) => {
        const characterName = profile.name;
        const back = t('tabs.place.backToMain', { characterName });
        const who = sideCharacter(characterName, views[profile.id]?.character);
        const keys = (
          <span className="tab-controls">
            <Icon name="popout" size={12} />
            <button
              aria-label={back}
              className="place"
              data-place-key="back"
              onClick={(event) => {
                // Not a raise of the window it is leaving.
                event.stopPropagation();
                places.popIn(profile.id);
              }}
              onMouseDown={keepFocus}
              title={back}
              type="button"
            >
              <Icon name="popin" />
            </button>
          </span>
        );
        return (
          <div
            aria-selected={false}
            className={`tab away-tab${stacked ? ' side-tab' : ''}`}
            data-accent={profile.accent}
            data-active="false"
            data-away-tab={profile.id}
            key={profile.id}
            onClick={() => places.raise(profile.id)}
            onKeyDown={(event) => {
              // A key on the back key below is that key's own press.
              if (event.target !== event.currentTarget) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              places.raise(profile.id);
            }}
            onMouseDown={keepFocus}
            role="tab"
            tabIndex={0}
            title={t('tabs.place.awayTooltip', { characterName })}
          >
            {stacked ? (
              <>
                <SideTabFace character={who}>
                  <CharacterBadge
                    api={api}
                    className={who.className}
                    name={characterName}
                    race={who.race}
                    session={profile.id}
                  />
                </SideTabFace>
                <SideTabText character={who} keys={keys} marks={[]} room={null} />
              </>
            ) : (
              <>
                <span className="who">
                  <span className="name">{characterName}</span>
                </span>
                {keys}
              </>
            )}
          </div>
        );
      })}
      {refused !== null && (
        <p className="remote-tabs-refused settings-warn" role="status">
          {refused}
        </p>
      )}
    </>
  );
}

export default memo(AwayTabs);
