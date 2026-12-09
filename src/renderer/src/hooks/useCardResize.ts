import { useCallback, useMemo, useRef } from 'react';

import type { CardFloor } from '../lib/cardDesktop';
import { LEAST_CARD, type CardId, type CardLayoutApi, type RailGridView } from '../lib/cards';
import { preferredSize } from '../lib/railCards';
import { resizedBy, resizedTo, type GridBox, type GridSize, type RailWidth } from '../lib/railGrid';
import type { ResizeEdge } from '../lib/resizeEdge';
import { useEdgeDrag, type EdgeGesture } from './useEdgeDrag';

export interface CardResize {
  /** Put on one of a rail card's resize handles. */
  begin(id: CardId, edge: ResizeEdge, event: React.PointerEvent<HTMLElement>): void;
  /** A double-click on a handle: back to the card's preferred size, as far as there is room. */
  reset(id: CardId): void;
}

/** Every card's floor but the console's: its heading and a row. */
const leastCard: CardFloor = () => LEAST_CARD;

interface Held {
  id: CardId;
  box: GridBox;
  /** Its floor, measured once as the handle is taken. */
  least: GridSize;
}

/**
 * Resizing a rail card from any corner or side, in whole grid cells (todo 09,
 * todo 01).
 *
 * A rail card is a fixed box that never resizes with its contents, and this
 * is the one way its box changes: by the person looking at it. The box is the
 * card's cells when the handle was taken, with the sides that handle moves
 * carried by how many cells the pointer has travelled since; a handle on the
 * left or top moves the card's spot too. It stops at the cards around it, at
 * the grid's edge and at the card's floor (`resizedBy`; `LEAST_CARD`, or the
 * console's 80 by 25 on the card desktop), so no two cards ever share a cell.
 */
export function useCardResize(
  layout: Pick<CardLayoutApi, 'placeOnRail'>,
  rail: RailGridView,
  /** The smallest box a card may be given, measured when a gesture asks (`useCardDesktop.least`). */
  least: CardFloor = leastCard
): CardResize {
  // Every placement is a new layout api; through a ref, so `reset` and
  // `begin` hold still for the memoised rail between gestures.
  const live = useRef(layout);
  live.current = layout;

  /** The card in `next`, kept off its neighbours, written down. */
  const place = useCallback(
    (id: CardId, next: (others: GridBox[], width: RailWidth) => GridBox) => {
      const width = rail.width();
      if (!width) return;
      const drawn = rail.drawn();
      const others = [...drawn].filter(([other]) => other !== id).map(([, other]) => other);
      live.current.placeOnRail(id, next(others, width), drawn, width);
    },
    [rail]
  );

  const { begin: hold } = useEdgeDrag<Held>(({ edge, x, y, from }: EdgeGesture<Held>, event) => {
    const cell = rail.frame()?.cell;
    if (!cell) return;
    const travel = {
      x: Math.round((event.clientX - x) / cell),
      y: Math.round((event.clientY - y) / cell)
    };
    place(from.id, (others, { columns }) =>
      resizedBy(from.box, edge, travel, others, columns, from.least)
    );
  });

  const begin = useCallback(
    (id: CardId, edge: ResizeEdge, event: React.PointerEvent<HTMLElement>) => {
      const box = rail.drawn().get(id);
      if (box) hold(edge, event, { id, box, least: least(id) });
    },
    [hold, rail, least]
  );

  const reset = useCallback(
    (id: CardId) => {
      const box = rail.drawn().get(id);
      if (!box) return;
      // A stacked rail draws every card the whole width.
      place(id, (others, { columns, stacked }) => {
        const wanted = preferredSize(id, columns);
        const size = stacked ? { ...wanted, w: columns } : wanted;
        return resizedTo(box, 'se', size, others, columns, least(id));
      });
    },
    [place, rail, least]
  );

  return useMemo(() => ({ begin, reset }), [begin, reset]);
}
