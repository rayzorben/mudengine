import { memo, useCallback } from 'react';

import type { IpcApi } from '@shared/ipc';
import type { GameViewState } from '../../hooks/useGameView';
import GameView, { type GameViewProps } from './GameView';
import GameWindow from './GameWindow';

export interface GameViewsProps extends Omit<GameViewProps, 'game' | 'api' | 'record'> {
  game: GameViewState;
  /** The view's calls, and the activity log the own window's and the pieces' moves are said in. */
  api: GameViewProps['api'] & Pick<IpcApi, 'cardSettings'>;
}

/** What the activity log calls the game view's own window, where a card's id goes. */
const GAME_VIEW = 'game view';

/**
 * Where the game view is drawn: over this window's consoles, in a window of
 * its own beside the classic view (user, 2026-12-08), or nowhere. The view is
 * keyed by character (todo 20261102-2220-01), the window is not, so a change
 * of character keeps the window where the player put it.
 */
function GameViews({ game, ...props }: GameViewsProps) {
  const { api, session } = props;
  const record = useCallback(
    (change: string) => api.cardSettings(session, GAME_VIEW, change),
    [api, session]
  );
  if (game.on) return <GameView key={session} game={game} record={record} {...props} />;
  if (!game.windowed) return null;
  return (
    <GameWindow
      characterName={props.view.character.name ?? props.profile?.name ?? null}
      home={game.home}
      onGone={game.windowGone}
      record={record}
    >
      <GameView key={session} game={game.inWindow} record={record} {...props} />
    </GameWindow>
  );
}

export default memo(GameViews);
