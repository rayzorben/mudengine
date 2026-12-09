/**
 * The console on the card desktop is never left under 80 columns by 25 rows
 * (user, 2026-12-08). When its terminal reports fewer, the console card grows
 * where it stands and the cards it would cover move aside (`pushedAside`).
 *
 * Only when the terminal itself says so, since straight after a placement the
 * box is new and the terminal's columns are not; and only once the rail has
 * held its width for `desktopSettleMs`, since it is drawn a frame or two at
 * another width as the desktop is turned on. Grown on either, it ran away:
 * every card was written in cells of a width about to go. A fit that lands at
 * the floor ends it. Recorded before anything moves.
 */
import { useEffect, useRef } from 'react';

import type { IpcApi } from '@shared/ipc';

import { CONSOLE_FLOOR_ROWS, type CardFloor } from '../lib/cardDesktop';
import type { CardLayoutApi } from '../lib/cards';
import { keptInside, pushedAside } from '../lib/railGrid';
import { CONSOLE_COLUMNS } from '../lib/splitter';
import { tuning } from '../lib/tuning';
import type { RailGrid } from './useRailGrid';

export function useConsoleFloor(
  api: Pick<IpcApi, 'cardSettings'>,
  desktop: { short: boolean; least: CardFloor },
  cards: Pick<CardLayoutApi, 'placeAll' | 'session'>,
  rail: Pick<RailGrid, 'view' | 'columns'>
): void {
  // Every placement is a new layout api; through a ref, so a placement does not restart the wait.
  const live = useRef(cards);
  live.current = cards;
  const { short, least } = desktop;
  const { view, columns } = rail;

  useEffect(() => {
    if (!short) return;
    const timer = window.setTimeout(() => {
      const box = view.drawn().get('console');
      const width = view.width();
      const floor = least('console');
      if (!box || !width || (box.w >= floor.w && box.h >= floor.h)) return;
      // Not drawn at its own width yet, or too narrow to hold it: the status rail says narrow.
      if (view.frame()?.columns !== width.columns || floor.w > width.columns) return;
      const grown = keptInside(
        { ...box, w: Math.max(box.w, floor.w), h: Math.max(box.h, floor.h) },
        width.columns
      );
      api.cardSettings(
        live.current.session,
        'console',
        `grown to ${grown.w} by ${grown.h} cells to hold ${CONSOLE_COLUMNS} by ${CONSOLE_FLOOR_ROWS}; cards it covered moved aside`
      );
      live.current.placeAll(pushedAside('console', grown, view.drawn(), width.columns), width);
    }, tuning().desktopSettleMs);
    return () => window.clearTimeout(timer);
  }, [api, short, least, view, columns]);
}
