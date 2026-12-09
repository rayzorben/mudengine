/**
 * Where the game view's HUD pieces stand in this window (`lib/gameHud.ts`):
 * kept in `localStorage`, one set for the view over the consoles and one for
 * the view in its own window, since the two windows differ in size. Every
 * change is said in the shown character's activity log before it is kept.
 */
import { useCallback, useMemo, useState } from 'react';

import { describeOutside, type ScreenBox } from '../lib/cardWindow';
import {
  describeShift,
  hudLabel,
  NO_SHIFT,
  readHudPlaces,
  withPlace,
  type HudPiece,
  type HudPlace,
  type HudPlaces,
  type HudShift
} from '../lib/gameHud';
import { readStored, writeStored } from '../lib/storage';

const PLACES_KEY = 'mudengine.gameView.hud';

export interface HudPlacesApi {
  places: HudPlaces;
  /** Moved within the view, or back to its place with `NO_SHIFT`. */
  move(piece: HudPiece, shift: HudShift): void;
  /** Let go past the window's edge: into a window of its own at `box`. */
  popOut(piece: HudPiece, box: ScreenBox): void;
  /** Its own window was moved or sized. */
  moveOutside(piece: HudPiece, box: ScreenBox): void;
  /** Its own window closed, or the browser refused it, which `why` says: back where it stood in the view. */
  bringIn(piece: HudPiece, why: 'closed' | 'refused'): void;
  /** Every piece back in its place in the view. */
  resetAll(): void;
}

export function useHudPlaces(windowed: boolean, record: (change: string) => void): HudPlacesApi {
  const key = windowed ? `${PLACES_KEY}.window` : PLACES_KEY;
  const [places, setPlaces] = useState<HudPlaces>(() =>
    readStored(
      key,
      (stored) => readHudPlaces(JSON.parse(stored)),
      () => ({})
    )
  );

  const change = useCallback(
    (piece: HudPiece, said: string, next: (was: HudPlace) => HudPlace) => {
      record(`${hudLabel(piece)}: ${said}`);
      setPlaces((all) => {
        const placed = withPlace(
          all,
          piece,
          next(all[piece] ?? { shift: NO_SHIFT, outside: null })
        );
        writeStored(key, JSON.stringify(placed));
        return placed;
      });
    },
    [key, record]
  );

  const move = useCallback(
    (piece: HudPiece, shift: HudShift) =>
      change(piece, describeShift(shift), (was) => ({ ...was, shift })),
    [change]
  );
  const popOut = useCallback(
    (piece: HudPiece, box: ScreenBox) =>
      change(piece, describeOutside(box), (was) => ({ ...was, outside: box })),
    [change]
  );
  const moveOutside = popOut;
  const bringIn = useCallback(
    (piece: HudPiece, why: 'closed' | 'refused') =>
      change(piece, describeOutside(why, 'left in the game view'), (was) => ({
        ...was,
        outside: null
      })),
    [change]
  );
  const resetAll = useCallback(() => {
    record('every piece back in its place');
    setPlaces(() => {
      writeStored(key, JSON.stringify({}));
      return {};
    });
  }, [key, record]);

  return useMemo(
    () => ({ places, move, popOut, moveOutside, bringIn, resetAll }),
    [places, move, popOut, moveOutside, bringIn, resetAll]
  );
}
