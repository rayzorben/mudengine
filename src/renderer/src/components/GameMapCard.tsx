/**
 * The Game Map card (Ray, 2026-12-09): the game view's map on a card, for a
 * player who keeps the classic view and wants that map beside the console.
 * The same `WorldCanvas` as the game view, with the room as the arena, its
 * floor strip and its zoom; none of the game view's other pieces. A room
 * clicked walks there, an exit on the arena steps through it and a monster is
 * picked, then attacked, as in the game view. See `mudengine-ui` ›
 * `parts/game.md`.
 */
import { memo, useCallback, useRef, useState } from 'react';

import type { VitalThresholds } from '@shared/character';
import type { GameViewConfig } from '@shared/gameViewConfig';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { WorldRoom } from '@shared/world';
import BentoCard, { type CardChrome } from './BentoCard';
import MapZoom from './game/MapZoom';
import WorldCanvas, { type WorldCanvasHandle } from './game/WorldCanvas';
import { useArenaTarget } from '../hooks/useArenaTarget';
import { useGameMap } from '../hooks/useGameMap';
import { useMapActions } from '../hooks/useMapActions';
import { useMapScene, type MapSlices } from '../hooks/useMapScene';
import { useRoomArt } from '../hooks/useRoomArt';
import { t } from '../lib/i18n';

/** The bridge calls the card makes, each addressed at its own character. */
export type GameMapApi = Pick<
  IpcApi,
  'gameMap' | 'onBlock' | 'everyBlock' | 'roomArt' | 'onRoomArt' | 'routeTo' | 'walkRoute' | 'input'
>;

export interface GameMapCardProps extends CardChrome, MapSlices {
  api: GameMapApi;
  session: SessionId;
  /** Where the party's gauges turn yellow and red. */
  hpLines: VitalThresholds;
  gameView: Pick<GameViewConfig, 'combatZoom' | 'roomArtOpacity'>;
  /** The route panel on a room a click could not walk to; null on another character's pinned float. */
  chooseOnMap: ((map: number, room: number) => void) | null;
}

function GameMapCard({
  api,
  session,
  hpLines,
  gameView,
  chooseOnMap,
  character,
  walk,
  loop,
  finds,
  learned,
  players,
  rounds,
  ...chrome
}: GameMapCardProps) {
  const scene = useMapScene({ character, walk, loop, finds, learned, players, rounds });
  const [detached, setDetached] = useState(false);
  const map = useGameMap(api, session, character.room.map, character.room.number, detached);
  const picture = useRoomArt(api, session);
  const canvas = useRef<WorldCanvasHandle>(null);
  const openRouteOn = useCallback(
    (room: WorldRoom) => chooseOnMap?.(room.map, room.room),
    [chooseOnMap]
  );
  const { send, move, walk: walkTo } = useMapActions(api, session, canvas, openRouteOn);
  const { picked, onFoe } = useArenaTarget(character, send);

  return (
    <BentoCard
      {...chrome}
      className="game-map-card"
      copyable={false}
      paned
      title={t('cards.gameMap.title')}
    >
      <div className="game-map-frame">
        <WorldCanvas
          api={api}
          candidates={scene.candidates}
          character={character}
          combatZoom={gameView.combatZoom}
          finds={scene.finds}
          found={scene.found}
          here={scene.here}
          hpLines={hpLines}
          map={map}
          onDetached={setDetached}
          onExit={move}
          onFoe={onFoe}
          onWalk={walkTo}
          picked={picked}
          picture={picture}
          players={scene.players}
          ref={canvas}
          roomArtOpacity={gameView.roomArtOpacity}
          rounds={scene.rounds}
          session={session}
          stops={scene.stops}
          trail={scene.trail}
        />
        <MapZoom canvas={canvas} detached={detached} />
      </div>
    </BentoCard>
  );
}

export default memo(GameMapCard);
