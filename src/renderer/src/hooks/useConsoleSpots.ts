/**
 * Where the player dragged the game view's console, open and shut (user,
 * 2026-12-08), kept per window in `localStorage`. Choosing a dock puts the
 * open console back where that dock stands.
 */
import { useCallback, useState } from 'react';

import type { GameDock } from '@shared/gameMap';
import { DOCKED, readConsoleSpots, type ConsoleSpot, type ConsoleSpots } from '../lib/gameDock';
import { readStored, writeStored } from '../lib/storage';

const SPOTS_KEY = 'mudengine.gameView.consoleSpots';

export interface ConsoleSpotsApi {
  spots: ConsoleSpots;
  /** The open or the shut console dragged to `spot`, or back where its dock puts it with null. */
  moveTo(which: keyof ConsoleSpots, spot: ConsoleSpot | null): void;
  /** A dock chosen: the open console goes where it stands. */
  dockTo(dock: GameDock): void;
}

export function useConsoleSpots(setDock: (dock: GameDock) => void): ConsoleSpotsApi {
  const [spots, setSpots] = useState<ConsoleSpots>(() =>
    readStored(
      SPOTS_KEY,
      (stored) => readConsoleSpots(JSON.parse(stored)),
      () => DOCKED
    )
  );
  const moveTo = useCallback((which: keyof ConsoleSpots, spot: ConsoleSpot | null) => {
    setSpots((was) => {
      const next = { ...was, [which]: spot };
      writeStored(SPOTS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  const dockTo = useCallback(
    (dock: GameDock) => {
      moveTo('open', null);
      setDock(dock);
    },
    [moveTo, setDock]
  );
  return { spots, moveTo, dockTo };
}
