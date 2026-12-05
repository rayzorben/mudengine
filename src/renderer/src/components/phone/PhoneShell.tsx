/**
 * The phone shell: the interface a small touch window shows in place of the
 * desktop layout. A phone is mostly for watching a character the automation
 * plays (user, 2026-12-05), so it opens on Watch, and the tab bar holds Watch,
 * Chat, Go and Loops, with the Pack and the character switcher under More.
 * The consoles stay mounted under it, as under the game view, so no session is
 * reopened and the size sent to the server holds.
 *
 * With a keyboard up the shell is the height still visible and the tab bar is
 * gone. Every command goes through the same `input` the console's keys do.
 */
import { memo, useCallback, useMemo, useState } from 'react';

import type { VitalsUiConfig } from '@shared/config';
import type { FoundRoom } from '@shared/destinations';
import type { IpcApi, SessionId, SessionSummary } from '@shared/ipc';
import type { MapLoader } from '@shared/map';
import { roomPictureUrl } from '@shared/roomArt';
import type { WorldRoom } from '@shared/world';
import type { LoopsModalState } from '../../hooks/useLoopsModal';
import { useKeyboardHeight } from '../../hooks/useKeyboardHeight';
import { usePhoneStory } from '../../hooks/usePhoneStory';
import { useRoomArtView } from '../../hooks/useRoomArt';
import type { SessionView } from '../../hooks/useSessionViews';
import { t } from '../../lib/i18n';
import type { LoopChoice, LoopDestination } from '../../lib/loops';
import { walkTo } from '../../lib/walkTo';
import { activityOf, PHONE_NAV, type PhonePage } from '../../lib/phone';
import { PackBody } from '../game/PackPanel';
import PhoneChat from './PhoneChat';
import PhoneCharacters from './PhoneCharacters';
import PhoneDock from './PhoneDock';
import PhoneHeader from './PhoneHeader';
import type { LoopFacts } from './PhoneLoopCard';
import PhoneLoops from './PhoneLoops';
import PhoneMap from './PhoneMap';
import PhoneMore from './PhoneMore';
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
  >;
  session: SessionId;
  /** Every character in this window, and the choice of which one shows. */
  sessions: readonly SessionSummary[];
  onSelect(session: SessionId): void;
  view: SessionView;
  /** Where health and mana turn to caution and critical, the player's own. */
  bands: VitalsUiConfig;
  loops: Pick<LoopsModalState, 'rows' | 'loading' | 'load'>;
  chooseLoop(choice: LoopChoice, destination: LoopDestination): void;
  loadMap: MapLoader;
  searchRooms(query: string): Promise<FoundRoom[]>;
  /** The route panel, on a room a walk cannot start on its own. */
  openRouteOn(room: WorldRoom, search: null): void;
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
  openRouteOn
}: PhoneShellProps) {
  const [page, setPage] = useState<PhonePage>('watch');
  const [sheet, setSheet] = useState<'more' | 'characters' | null>(null);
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
  const { character } = view;
  const loop = useMemo<LoopFacts>(
    () => ({ progress: view.loop, tally: character.tally, statsBase: view.statsBase, stop }),
    [view.loop, character.tally, view.statsBase, stop]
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
            onPick={pick}
            send={send}
            session={session}
            story={story}
          />
        )}
        {page === 'chat' && (
          <PhoneChat players={view.players} self={character.name} talk={view.talk} />
        )}
        {page === 'pack' && (
          <div className="phone-pack">
            <PackBody character={character} />
          </div>
        )}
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
      {sheet === 'more' && (
        <PhoneMore onClose={closeSheet} openPack={openPack} pickCharacter={pick} />
      )}
      {!keyboard.up && (
        <nav aria-label={t('phone.nav.aria')} className="phone-nav">
          {PHONE_NAV.map((one) => (
            <button
              aria-current={one === page ? 'page' : undefined}
              key={one}
              onClick={() => setPage(one)}
              type="button"
            >
              <span aria-hidden="true">{NAV_ICONS[one]}</span>
              <span>{NAV_LABELS[one]}</span>
            </button>
          ))}
          <button
            aria-current={page === 'pack' ? 'page' : undefined}
            aria-haspopup="true"
            onClick={() => setSheet('more')}
            type="button"
          >
            <span aria-hidden="true">⋯</span>
            <span>{t('phone.tab.more')}</span>
          </button>
        </nav>
      )}
    </div>
  );
}

export default memo(PhoneShell);
