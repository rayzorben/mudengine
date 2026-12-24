/**
 * The phone shell: the interface a small touch window shows in place of the
 * desktop layout. A phone is mostly for watching a character the automation
 * plays (user, 2026-12-05), so it opens on Watch, and the tab bar holds Watch,
 * Chat, Go and Loops around the control button, whose sheet has the moving
 * controls, every switch, the Pack and the character switcher (user, 2026-12-05).
 * The consoles stay mounted under it, as under the game view, so no session is
 * reopened and the size sent to the server holds.
 *
 * With a keyboard up the shell is the height still visible and the tab bar is
 * gone. Every command goes through the same `input` the console's keys do.
 */
import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';

import type { VitalsUiConfig } from '@shared/config';
import type { FoundRoom } from '@shared/destinations';
import type { IpcApi, SessionId, SessionSummary } from '@shared/ipc';
import type { MapLoader } from '@shared/map';
import { roomPictureUrl } from '@shared/roomArt';
import type { WorldRoom } from '@shared/world';
import type { LoopsModalState } from '../../hooks/useLoopsModal';
import { useKeyboardHeight } from '../../hooks/useKeyboardHeight';
import type { CardContexts } from '../../hooks/useCardContext';
import type { PinnedToolbar } from '../../hooks/useToolbarPins';
import { usePhoneStory } from '../../hooks/usePhoneStory';
import { useRoomArtView } from '../../hooks/useRoomArt';
import type { SessionView } from '../../hooks/useSessionViews';
import { t } from '../../lib/i18n';
import type { LoopChoice } from '../../lib/loops';
import { walkTo } from '../../lib/walkTo';
import { activityOf, PHONE_NAV, type PhonePage } from '../../lib/phone';
import Icon from '../Icon';
import PhoneChat from './PhoneChat';
import PhoneCharacters from './PhoneCharacters';
import PhoneControl from './PhoneControl';
import PhoneDock from './PhoneDock';
import PhoneHeader from './PhoneHeader';
import PhoneLink from './PhoneLink';
import type { LoopFacts } from './PhoneLoopCard';
import PhoneLoops from './PhoneLoops';
import PhoneMap from './PhoneMap';
import PhonePack from './PhonePack';
import PhoneWalkCard from './PhoneWalkCard';
import PhoneWatch from './PhoneWatch';

export interface PhoneShellProps {
  api: Pick<
    IpcApi,
    | 'input'
    | 'stopMoving'
    | 'routeTo'
    | 'walkRoute'
    | 'portrait'
    | 'onPortrait'
    | 'roomArt'
    | 'onRoomArt'
    | 'onBlock'
    | 'everyBlock'
  >;
  session: SessionId;
  /** Every character in this window, and the choice of which one shows. */
  sessions: readonly SessionSummary[];
  onSelect(session: SessionId): void;
  view: SessionView;
  /** Where health and mana turn to caution and critical, the player's own. */
  bands: VitalsUiConfig;
  loops: Pick<LoopsModalState, 'rows' | 'loading' | 'load'>;
  chooseLoop(choice: LoopChoice): void;
  loadMap: MapLoader;
  searchRooms(query: string): Promise<FoundRoom[]>;
  /** The route panel, on a room a walk cannot start on its own. */
  openRouteOn(room: WorldRoom, search: null): void;
  /** A character's toolbar, which the control sheet draws for the shown one. */
  toolbarFor: CardContexts['toolbarFor'];
  /** This client's pinned toolbar buttons, the sheet's tiles. */
  pins: PinnedToolbar;
}

/** One glyph per tab; drawn, so it stays in code. */
const NAV_ICONS: Record<(typeof PHONE_NAV)[number], string> = {
  watch: '◉',
  chat: '💬',
  go: '⌖',
  loops: '↻'
};

const NAV_LABELS: Record<(typeof PHONE_NAV)[number], string> = {
  watch: t('phone.tab.watch'),
  chat: t('phone.tab.chat'),
  go: t('phone.tab.go'),
  loops: t('phone.tab.loops')
};

function PhoneShell({
  api,
  session,
  sessions,
  onSelect,
  view,
  bands,
  loops,
  chooseLoop,
  loadMap,
  searchRooms,
  openRouteOn,
  toolbarFor,
  pins
}: PhoneShellProps) {
  const [page, setPage] = useState<PhonePage>('watch');
  const [sheet, setSheet] = useState<'control' | 'characters' | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  const pick = useCallback(() => setSheet('characters'), []);
  const openPack = useCallback(() => setPage('pack'), []);
  const keyboard = useKeyboardHeight();
  const story = usePhoneStory(api, session);
  const picture = useRoomArtView(api, session).picture;
  const art = picture === null ? null : roomPictureUrl(picture);
  const send = useCallback((line: string) => void api.input(session, `${line}\r`), [api, session]);
  const stop = useCallback(() => void api.stopMoving(session), [api, session]);
  const goTo = useCallback(
    (room: WorldRoom) => walkTo(room, { api, session, openRouteOn }),
    [api, session, openRouteOn]
  );
  const toWatch = useCallback(() => setPage('watch'), []);
  const toggleControl = useCallback(
    () => setSheet((open) => (open === 'control' ? null : 'control')),
    []
  );
  const { character } = view;
  const loop = useMemo<LoopFacts>(
    () => ({ progress: view.loop, tally: character.tally, statsBase: view.statsBase, stop }),
    [view.loop, character.tally, view.statsBase, stop]
  );
  const toolbar = useMemo(() => toolbarFor(session, view), [toolbarFor, session, view]);
  const walkCard = useMemo<ReactNode>(
    () => <PhoneWalkCard loop={view.loop} stop={stop} walk={view.walk} />,
    [view.loop, view.walk, stop]
  );
  const entry = sessions.find((one) => one.id === session);
  const tab = (one: (typeof PHONE_NAV)[number]) => (
    <button
      aria-current={one === page ? 'page' : undefined}
      key={one}
      onClick={() => setPage(one)}
      type="button"
    >
      <span aria-hidden="true">{NAV_ICONS[one]}</span>
      <span>{NAV_LABELS[one]}</span>
    </button>
  );
  return (
    <div
      className="phone-shell"
      data-keyboard={keyboard.up ? 'up' : undefined}
      data-page={page}
      style={{ height: keyboard.height }}
    >
      {page !== 'watch' && (
        <PhoneHeader
          api={api}
          bands={bands}
          character={character}
          compact={keyboard.up}
          onPick={pick}
          session={session}
        />
      )}
      <main className="phone-page">
        {page === 'watch' && (
          <PhoneWatch
            activity={activityOf({
              engaged: character.combat.engaged,
              resting: character.vitals.resting || character.vitals.meditating,
              walking: view.walk.status === 'walking',
              looping: view.loop.status === 'running'
            })}
            api={api}
            art={art}
            auto={view.automation.enabled}
            bands={bands}
            character={character}
            keyboard={keyboard.up}
            lines={view.lines}
            loop={loop}
            walk={walkCard}
            onPick={pick}
            send={send}
            session={session}
            story={story}
          />
        )}
        {page === 'chat' && (
          <PhoneChat players={view.players} self={character.name} talk={view.talk} />
        )}
        {page === 'pack' && <PhonePack character={character} />}
        {page === 'loops' && (
          <PhoneLoops
            choose={chooseLoop}
            load={loops.load}
            loading={loops.loading}
            rows={loops.rows}
            art={art}
            loop={loop}
          />
        )}
        {page === 'go' && (
          <PhoneMap
            character={character}
            finds={view.finds}
            goTo={goTo}
            load={loadMap}
            onChosen={toWatch}
            search={searchRooms}
            walk={walkCard}
          />
        )}
      </main>
      {page === 'chat' && <PhoneDock send={send} />}
      {sheet === 'characters' && (
        <PhoneCharacters
          active={session}
          onClose={closeSheet}
          onSelect={onSelect}
          sessions={sessions}
        />
      )}
      {sheet === 'control' && (
        <PhoneControl
          onClose={closeSheet}
          openPack={openPack}
          pickCharacter={pick}
          pins={pins}
          toolbar={toolbar}
        />
      )}
      {!keyboard.up && entry !== undefined && <PhoneLink entry={entry} toolbar={toolbar} />}
      {!keyboard.up && (
        <nav aria-label={t('phone.nav.aria')} className="phone-nav">
          {PHONE_NAV.slice(0, 2).map(tab)}
          <button
            aria-expanded={sheet === 'control'}
            aria-label={t('phone.control.open')}
            className="phone-control-button"
            data-auto={toolbar.switches?.automation === true ? 'on' : 'off'}
            data-moving={toolbar.movement.moving ? 'true' : undefined}
            onClick={toggleControl}
            type="button"
          >
            <Icon name={sheet === 'control' ? 'close' : 'bolt'} size={24} />
          </button>
          {PHONE_NAV.slice(2).map(tab)}
        </nav>
      )}
    </div>
  );
}

export default memo(PhoneShell);
