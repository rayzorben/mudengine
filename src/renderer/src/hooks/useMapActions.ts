/**
 * What a press on the game map sends, for the game view and the Game Map card:
 * a line typed for the character, a step through an exit (the map follows the
 * character again first) and a room walked to. See `mudengine-ui` ›
 * `parts/game.md`.
 */
import { useCallback, type RefObject } from 'react';

import type { GameCell } from '@shared/gameMap';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { Direction, WorldRoom } from '@shared/world';
import type { WorldCanvasHandle } from '../components/game/WorldCanvas';
import { walkToCell } from '../lib/walkTo';

export function useMapActions(
  api: Pick<IpcApi, 'input' | 'routeTo' | 'walkRoute'>,
  session: SessionId,
  canvas: RefObject<WorldCanvasHandle>,
  /** The route panel on a room a click could not walk to. */
  openRouteOn: (room: WorldRoom, search: null) => void
) {
  const send = useCallback((line: string) => void api.input(session, `${line}\r`), [api, session]);
  const move = useCallback(
    (direction: Direction) => {
      canvas.current?.follow();
      send(direction);
    },
    [canvas, send]
  );
  const walk = useCallback(
    (cell: GameCell) => walkToCell(cell, { api, session, openRouteOn }),
    [api, session, openRouteOn]
  );
  return { send, move, walk };
}
