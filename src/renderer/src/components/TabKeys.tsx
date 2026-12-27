/**
 * The keys on this install's own character tabs: dial or hang up, stop
 * reconnecting, move the character, its settings, and close. Across the top
 * the health bar sits among them (`children`); down a side it has a line of
 * its own and the keys come out under the pointer.
 */
import type { ReactNode } from 'react';

import Icon from './Icon';
import TabPlaceKeys from './TabPlaceKeys';
import type { TabPlaces } from '../hooks/useTabPlaces';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { SessionId, SessionSummary } from '@shared/ipc';
import { dialWaits, type ConnectionPhase } from '@shared/types';

export interface TabKeysApi {
  /**
   * Dial this character, or hang it up — whichever its phase calls for.
   *
   * Addressed, and deliberately not the window's own connect command: the rail
   * reports on the characters nobody is looking at, so the one being dialled is
   * usually not the one on screen. A control here that acted on the *shown*
   * character would disconnect the wrong one, which on this realm is not free
   * (docs/greatermud/combat.md).
   */
  onToggleConnection(session: SessionId): void;
  /** Stop reconnecting this character: the tab's second control while a reconnect runs. */
  onStopRetrying(session: SessionId): void;
  /** Open this character's own settings. */
  onEdit(session: SessionId): void;
  onClose(session: SessionId): void;
}

export default function TabKeys({
  session,
  phase,
  places,
  editable,
  onToggleConnection,
  onStopRetrying,
  onEdit,
  onClose,
  children
}: TabKeysApi & {
  session: SessionSummary;
  phase: ConnectionPhase;
  places: TabPlaces;
  /** Whether the character has a file for the pencil to open. */
  editable: boolean;
  children?: ReactNode;
}) {
  // Only a close is waited for. A dial with no answer yet, or a
  // reconnect's wait, takes a press as *dial now* (todo 22).
  const busy = dialWaits(phase);
  /*
   * A reconnect running gets its own Stop beside the dial.
   *
   * The phase during a ladder's wait is `closed`, so without it there
   * was no control anywhere in the client that meant *stop trying*.
   * It used to take the dial's place, which left a player watching a
   * restarted realm with no way to dial now (todo 22). See
   * `SessionSummary.retrying`.
   */
  const retrying = session.retrying && phase !== 'connected';
  // One string for the dial's aria-label and its title, so the two
  // cannot drift; the busy tooltips layer on top of it below.
  const dialLabel =
    phase === 'connected'
      ? t('tabs.tab.dialDisconnectAria', { characterName: session.name })
      : t('tabs.tab.dialConnectAria', { characterName: session.name });

  return (
    <span className="tab-controls">
      {/*
        Dial or hang up, from the tab that says who it is.

        Until this existed the only way to reconnect a character was
        `Ctrl/Cmd K` and a command whose label names *the character on
        screen* — and the rail exists precisely because three of four
        characters are not on screen. A player watching one tab go
        `offline` had to switch to it, connect, and switch back.

        It states the *action*, not the state: a play triangle where
        the character is disconnected, a stop square where it is in
        the realm. The phase is already on the tab in words and
        colour, so a button repeating it would be a third statement of
        the same fact and no way to act on it.
      */}
      <button
        aria-label={dialLabel}
        className="dial"
        data-phase={phase}
        disabled={busy}
        onClick={(event) => {
          // The tab underneath would otherwise select the character
          // being dialled, which is a switch nobody asked for — and on
          // a hang-up it would put the character being disconnected on
          // screen, which is the opposite of what was asked.
          event.stopPropagation();
          onToggleConnection(session.id);
        }}
        // Clicked, never typed into: the caret stays in the game.
        onMouseDown={keepFocus}
        title={
          busy
            ? t('tabs.tab.dialClosingTooltip')
            : phase === 'connecting'
              ? t('tabs.tab.dialAgainTooltip', { characterName: session.name })
              : retrying
                ? t('tabs.tab.dialNowTooltip', { characterName: session.name })
                : dialLabel
        }
        type="button"
      >
        <Icon name={phase === 'connected' ? 'stop' : 'play'} />
      </button>

      {retrying && (
        <button
          aria-label={t('tabs.tab.dialStopRetryingAria', { characterName: session.name })}
          className="stop-retrying"
          onClick={(event) => {
            // Not a switch to this character, as for the dial.
            event.stopPropagation();
            onStopRetrying(session.id);
          }}
          onMouseDown={keepFocus}
          title={t('tabs.tab.dialStopRetryingAria', { characterName: session.name })}
          type="button"
        >
          <Icon name="stop" />
        </button>
      )}

      {children}

      <TabPlaceKeys places={places} session={session} />

      {/*
        The character's own settings, one press instead of a menu. Only for a
        character that has a file — a session whose file was deleted has
        nothing to open, and a button that does nothing is worse than none.
      */}
      {editable && (
        <button
          aria-label={t('tabs.tab.editAria', { characterName: session.name })}
          className="edit"
          onClick={(event) => {
            // The tab underneath would otherwise select the character
            // being edited, which is a switch nobody asked for.
            event.stopPropagation();
            onEdit(session.id);
          }}
          // The settings screen takes the caret itself; the button
          // must not fight it for one on the way there.
          onMouseDown={keepFocus}
          title={t('tabs.tab.editAria', { characterName: session.name })}
          type="button"
        >
          <Icon name="edit" />
        </button>
      )}

      <button
        aria-label={t('tabs.tab.closeAria', { characterName: session.name })}
        className="close"
        onClick={(event) => {
          // The tab underneath would otherwise select the character being
          // closed, which is a switch nobody asked for.
          event.stopPropagation();
          onClose(session.id);
        }}
        onMouseDown={keepFocus}
        title={t('tabs.tab.closeAria', { characterName: session.name })}
        type="button"
      >
        <Icon name="close" />
      </button>
    </span>
  );
}
