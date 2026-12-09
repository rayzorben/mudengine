/**
 * The shown character's cards in the layout this window draws, composed for
 * `App`: the switch (`useCardDesktop`), that kind's arrangement
 * (`useCardLayout`), the rail's grid, and on the card desktop the terminal
 * drawn over the console card (`useConsoleSlot`) and kept at its floor
 * (`useConsoleFloor`).
 *
 * The first desktop is made when the switch is pressed, off the classic layout
 * then on screen, and kept; a desktop made later (another character, a reset)
 * comes from storage alone, so nothing is measured in a render.
 */
import { useCallback, useMemo, type RefObject } from 'react';

import type { CardsSide } from '@shared/config';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { TerminalSize } from '@shared/types';

import { desktopFrom, type CardFloor } from '../lib/cardDesktop';
import type { CardLayout, CardLayoutApi } from '../lib/cards';
import { writeStored } from '../lib/storage';
import { useCardDesktop, type CardDesktop } from './useCardDesktop';
import { layoutKey, normalizeLayout, storedLayout, useCardLayout } from './useCardLayout';
import { useConsoleFloor } from './useConsoleFloor';
import { useConsoleSlot } from './useConsoleSlot';
import { useRailGrid, type RailGrid } from './useRailGrid';

export interface DeskSwitch extends CardDesktop {
  /** Between the classic layout and the card desktop, from the Layout panel's console tiles. */
  toggle(): void;
}

export function useDeskLayout(
  api: Pick<IpcApi, 'cardSettings'>,
  session: SessionId,
  railSide: CardsSide,
  workspace: RefObject<HTMLElement>,
  /** The shown terminal's size as last reported (`useCardDesktop`). */
  shown: TerminalSize
): { cards: CardLayoutApi; desktop: DeskSwitch; railGrid: RailGrid & { least: CardFloor } } {
  const desktop = useCardDesktop(api, session, railSide, shown);
  const { keptStart, measureStart, choose, kind } = desktop;

  /*
   * A character with no desktop kept: its classic arrangement with the
   * console beside it, from the start kept when the desktop was first turned
   * on; without one, the console at the top and the cards under it.
   */
  const fresh = useCallback((): CardLayout => {
    const classic = storedLayout(session, 'classic') ?? normalizeLayout({});
    const start = keptStart();
    return normalizeLayout(
      start
        ? desktopFrom(classic, start)
        : {
            ...classic,
            rail: ['console', ...classic.rail],
            spots: { ...classic.spots, console: { x: 0, y: 0 } }
          },
      'desktop'
    );
  }, [session, keptStart]);

  const cards = useCardLayout(session, kind, fresh);
  const railGrid = useRailGrid();
  useConsoleSlot(workspace, kind === 'desktop', cards);
  useConsoleFloor(api, desktop, cards, railGrid);

  const toggle = useCallback(() => {
    if (kind === 'desktop') {
      choose('classic');
      return;
    }
    // Recorded, then measured off the classic layout on screen and made from what it shows.
    choose('desktop', () => {
      const start = measureStart();
      if (start && session && storedLayout(session, 'desktop') === null) {
        writeStored(
          layoutKey(session, 'desktop'),
          JSON.stringify(normalizeLayout(desktopFrom(cards, start), 'desktop'))
        );
      }
    });
  }, [kind, choose, measureStart, session, cards]);

  const withToggle = useMemo(() => ({ ...desktop, toggle }), [desktop, toggle]);
  // The grid carries each card's floor, so a resize on it stops at the console's.
  const { least } = desktop;
  const grid = useMemo(() => ({ ...railGrid, least }), [railGrid, least]);
  return { cards, desktop: withToggle, railGrid: grid };
}
