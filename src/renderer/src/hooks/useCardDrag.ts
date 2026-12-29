import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { insertionIndex } from '../lib/reorder';
import {
  CELLS_PER_ROW,
  keptInside,
  nearestFree,
  pushedAside,
  type GridBox,
  type RailWidth
} from '../lib/railGrid';
import { snapTarget, type SnapBox, type SnapSide } from '../lib/snap';
import {
  isConsoleCard,
  type CardId,
  type CardLayoutApi,
  type RailGridView,
  type Strip
} from '../lib/cards';
import { leftTheWindow, windowSizeFor } from '../lib/cardWindow';
import { viewportNow } from '../lib/measure';
import { drawnOn } from '../lib/railCards';
import { tuning } from '../lib/tuning';
import { floatSizeOf } from './useCardLayout';

/**
 * Where a card would land if the pointer were released now.
 *
 * A strip target carries its strip and the insertion index, so the indicator
 * can be drawn *between* two cards rather than on one of them: a drop that
 * lands somewhere the player was not shown is a drop they have to undo. A
 * rail target carries the free cells it would take on the grid, and a snap
 * the box it would land in, in client pixels, for the same reason: each
 * indicator is drawn as that box, so what is shown is the arrangement itself
 * rather than a hint about it, with the rail as drawn, which it is cells of.
 */
export type DropTarget =
  | { where: 'lane'; lane: Strip; index: number }
  | { where: 'grid'; box: GridBox; rail: RailWidth }
  | { where: 'snap'; to: CardId; side: SnapSide; box: SnapBox }
  | { where: 'float' }
  /** Past the edge of the client's window: let go there, it opens in a window of its own. */
  | { where: 'outside' };

export interface DragState {
  id: CardId;
  /** Where the pointer is, in client coordinates, for the ghost to follow. */
  x: number;
  y: number;
  target: DropTarget;
  /** True once the pointer has moved far enough that this is a drag, not a click. */
  live: boolean;
  /**
   * Whether it can land on the rail or in a strip. A card already floating
   * stays floating wherever it is let go (user, 2026-12-08): the Dock
   * button puts it back on the rail.
   */
  docks: boolean;
  /**
   * The shape of what was picked up — the card's own box, or a put-away
   * card's chip — so the ghost is that shape and the gap opened for it on a
   * lane is that size. Somebody dragging a card should feel the card move,
   * not a label.
   */
  shape: 'card' | 'chip';
  size: { w: number; h: number };
  /** Where inside that box the pointer took hold, so the ghost does not jump. */
  grab: { dx: number; dy: number };
}

export interface CardDrag {
  state: DragState | null;
  /**
   * Put on a card header. Starts a drag if the pointer travels far enough.
   *
   * `fromControl` is for a handle that *is* a button — a put-away card's chip
   * — where the press is otherwise refused as a click on a control inside the
   * header. The chip's click still fires if the pointer does not travel.
   */
  begin(id: CardId, event: React.PointerEvent, options?: { fromControl?: boolean }): void;
}

/** One strip's box and the midpoints of the cards in it, left to right. */
interface StripShape {
  lane: Strip;
  box: DOMRect;
  slots: number[];
}

interface Origin {
  id: CardId;
  x: number;
  y: number;
  /** Offset from the pointer to the float's own corner, so it does not jump. */
  grab: { dx: number; dy: number } | null;
  /** Where it floated when it was picked up, which is where it comes back to from a window of its own. */
  was: { x: number; y: number } | null;
  floating: boolean;
  shape: DragState['shape'];
  size: DragState['size'];
  /** Where inside the grabbed box the pointer took hold. */
  hold: DragState['grab'];
}

/** Whether what is in hand can land on the rail or in a strip (`DragState.docks`). */
function docks(at: Origin): boolean {
  return !at.floating;
}

/** Whether the strips open for what is in hand: never for the console, which they dock to. */
function stripsFor(at: Origin): boolean {
  return docks(at) && !isConsoleCard(at.id);
}

/**
 * Whether a point is over the terminal: on the card desktop the rail lies
 * under it, and a card let go there floats over the console as it does
 * beside the rail. Measured when asked.
 */
function overConsole(x: number, y: number): boolean {
  const box = document.querySelector('.workspace > .terminal-stack')?.getBoundingClientRect();
  return box !== undefined && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

/**
 * A drag held at the rail's top or bottom edge scrolls it a row a move, so
 * a card can be carried to rows the rail is not showing. The top edge is the
 * rail head's foot, since the head stays over the cards.
 */
function scrollAtEdge(rail: RailGridView, y: number): void {
  const row = (rail.frame()?.cell ?? 0) * CELLS_PER_ROW;
  const scroller = rail.scroller();
  const seen = rail.seen();
  if (!scroller || !seen) return;
  const { top, bottom } = seen;
  if (row <= 0 || y < top || y > bottom) return;
  if (y > bottom - row) scroller.scrollTop += row;
  else if (y < top + row) scroller.scrollTop -= row;
}

/**
 * Dragging a card from one place on the instrument to another.
 *
 * One machine for both directions, because they are the same gesture: a card is
 * picked up, the pointer says where it would go, and releasing puts it there.
 * Splitting it into "reorder" and "pop out" would mean two sets of hit-testing
 * that have to agree about where the rail ends, and they would stop agreeing.
 *
 * The drop target is computed continuously and shown continuously — the rail
 * opens a gap the card's size, a float follows the pointer — so releasing never
 * does something the player was not already looking at.
 */
export function useCardDrag(
  layout: CardLayoutApi,
  workspaceRef: React.RefObject<HTMLElement>,
  rail: RailGridView
): CardDrag {
  const [state, setDrawn] = useState<DragState | null>(null);
  const origin = useRef<Origin | null>(null);
  /*
   * Read by the pointermove and pointerup listeners, which are registered once
   * per drag and must not close over a stale target. Set with the state rather
   * than on render: a move and a release can both arrive before React draws
   * the move, and the release read the drag as not yet started and dropped a
   * card flicked past the edge.
   */
  const latest = useRef<DragState | null>(null);
  const setState = useCallback((next: DragState | null): void => {
    latest.current = next;
    setDrawn(next);
  }, []);

  /**
   * Both strips on screen, measured now.
   *
   * Re-measured per move rather than cached at pointerdown, because the strips
   * genuinely move during a drag: they appear as empty drop zones the moment
   * one starts, so a set measured before that would not include the two places
   * a card most needs to be droppable into. A handful of rects at pointer rate
   * is cheap; a drop target that cannot be reached is not.
   */
  const measure = useCallback((): StripShape[] => {
    const strips: StripShape[] = [];
    for (const [selector, lane] of [
      ['.dock-above', 'above'],
      ['.dock-below', 'below']
    ] as const) {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) continue;
      strips.push({
        lane,
        box: element.getBoundingClientRect(),
        slots: Array.from(element.querySelectorAll<HTMLElement>('[data-card]')).map((card) => {
          const { left, right } = card.getBoundingClientRect();
          return (left + right) / 2;
        })
      });
    }
    return strips;
  }, []);

  /**
   * The free cells on the rail's grid nearest where the card in hand is held,
   * or null when the pointer is not over the rail.
   *
   * The card keeps its rail size wherever it came from (`drawnOn`), and its
   * corner is where the hold puts it: a card from the rail is held where it
   * was grabbed, and anything else by its heading, so a float of another
   * shape does not land far from the pointer.
   */
  const gridTarget = useCallback(
    (at: Origin, x: number, y: number): Extract<DropTarget, { where: 'grid' }> | null => {
      const box = rail.seen();
      const frame = rail.frame();
      const width = rail.width();
      if (!box || !frame || !width) return null;
      // Over the rail head is not over a row of the grid.
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
      const { w, h } = drawnOn(at.id, layout, width);
      const size = { w, h };
      const dx = Math.min(at.hold.dx, size.w * frame.cell);
      const dy = Math.min(at.hold.dy, frame.cell * CELLS_PER_ROW);
      const others = [...rail.drawn()].filter(([id]) => id !== at.id).map(([, other]) => other);
      const wanted = {
        x: Math.round((x - dx - frame.left) / frame.cell),
        y: Math.round((y - dy - frame.top) / frame.cell),
        ...size
      };
      // The console lands where it is let go, kept on the grid, and the cards
      // under it move aside (`pushedAside`): no gap is ever as big as it is.
      const cells = isConsoleCard(at.id)
        ? keptInside(wanted, width.columns)
        : nearestFree(wanted, others, width.columns);
      return { where: 'grid', box: cells, rail: width };
    },
    [layout, rail]
  );

  /**
   * Every card standing over the console, measured now, except the one in
   * hand.
   *
   * Floats only: they are the one placement with geometry of its own, and a
   * card in a lane is already lined up with its neighbours — dropping one
   * beside another there is what docking does. A pinned float belonging to
   * another character is measured with the rest, because it is on screen and
   * what is on screen is what a player is aiming at; only the dragged card's
   * own layout is written to.
   */
  const neighbours = useCallback((id: CardId) => {
    const found: Array<{ id: CardId; box: SnapBox }> = [];
    for (const element of document.querySelectorAll<HTMLElement>('[data-card-float]')) {
      const other = element.dataset['cardFloat'];
      if (other === undefined || other === id) continue;
      const box = element.getBoundingClientRect();
      found.push({
        id: other as CardId,
        box: { x: box.left, y: box.top, w: box.width, h: box.height }
      });
    }
    return found;
  }, []);

  /**
   * Over the console: a card already there to line up with, else a float.
   *
   * Hit-tested on the dragged card's **own box** rather than on the
   * pointer: what the player is lining up is the card's edge, and where
   * they happen to have grabbed it decides nothing. A float has already
   * moved under the hand by the time this runs, so the box is computed
   * from the pointer and the hold rather than read back from the DOM —
   * one formula for a float that is following and a ghost that is not.
   */
  const floatTarget = useCallback(
    (at: Origin, x: number, y: number): DropTarget => {
      const dragged: SnapBox = {
        x: x - at.hold.dx,
        y: y - at.hold.dy,
        w: at.size.w,
        h: at.size.h
      };
      /*
       * A chip is not snapped: a put-away card's chip is a label, and its box
       * would be copied into the card's own width or height — the same reason
       * the rail's gap for a chip is the height a rail card ships at rather
       * than the chip's. Dropped over the console it floats at its usual size,
       * and can be snapped from there.
       */
      if (at.shape === 'card' && dragged.w > 0 && dragged.h > 0) {
        const snap = snapTarget(dragged, neighbours(at.id), tuning().snapDistance);
        if (snap !== null) {
          return { where: 'snap', to: snap.id, side: snap.side, box: snap.box };
        }
      }
      return { where: 'float' };
    },
    [neighbours]
  );

  /** Which lane and index the pointer is over, or a float if it is over none. */
  const targetFor = useCallback(
    (x: number, y: number): DropTarget => {
      const at = origin.current;
      if (!at) return { where: 'float' };
      // A card already floating stays floating (user, 2026-12-08).
      if (!docks(at)) return floatTarget(at, x, y);
      /*
       * The strips first.
       *
       * They overlay the console's edges while a drag is running, so where they
       * overlap the rail's box the nearer intent is the strip: somebody holding a
       * card over the foot of the console means the foot of the console.
       */
      for (const strip of stripsFor(at) ? measure() : []) {
        const { box } = strip;
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
        // Between the two cards whose midpoints straddle the pointer. The same
        // rule the tab rail drags by, stated once in `lib/reorder.ts`: two
        // copies of it drift into an indicator that points at one gap while the
        // drop lands in another.
        return { where: 'lane', lane: strip.lane, index: insertionIndex(strip.slots, x) };
      }
      if (!isConsoleCard(at.id) && overConsole(x, y)) return floatTarget(at, x, y);
      const cells = gridTarget(at, x, y);
      if (cells !== null) return cells;
      return floatTarget(at, x, y);
    },
    [floatTarget, gridTarget, measure]
  );

  const begin = useCallback(
    (id: CardId, event: React.PointerEvent, options?: { fromControl?: boolean }) => {
      // Only the primary button, and never from a control inside the header:
      // the close button and the face crumbs are things you click.
      if (event.button !== 0) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!options?.fromControl && target?.closest('button, input, a')) return;

      const existing = layout.floatOf(id);
      const workspace = workspaceRef.current?.getBoundingClientRect() ?? null;
      /*
       * The box that was picked up, measured now: the card behind a header,
       * or the chip itself. Its size is what the ghost and the gap take, and
       * where in it the pointer landed is what keeps the ghost from jumping.
       */
      const handle = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
      const card = handle?.closest<HTMLElement>('[data-card]') ?? null;
      const box = (card ?? handle)?.getBoundingClientRect() ?? null;
      const shape: DragState['shape'] = card ? 'card' : 'chip';
      const size = box ? { w: box.width, h: box.height } : { w: 0, h: 0 };
      const hold = box
        ? { dx: event.clientX - box.left, dy: event.clientY - box.top }
        : { dx: 0, dy: 0 };
      origin.current = {
        id,
        x: event.clientX,
        y: event.clientY,
        // A float is dragged by the point it was grabbed at, not by its corner,
        // so it does not leap under the hand on the first pixel of movement.
        grab:
          existing && workspace
            ? {
                dx: event.clientX - (workspace.left + existing.x * workspace.width),
                dy: event.clientY - (workspace.top + existing.y * workspace.height)
              }
            : null,
        was: existing ? { x: existing.x, y: existing.y } : null,
        floating: existing !== undefined,
        shape,
        size,
        hold
      };

      setState({
        id,
        x: event.clientX,
        y: event.clientY,
        target: { where: 'float' },
        live: false,
        docks: docks(origin.current),
        shape,
        size,
        grab: hold
      });
      // Refuses the mouse's attempt to park the caret, exactly as `keepFocus`
      // does: a card is read, never typed into.
      event.preventDefault();
    },
    [layout, workspaceRef]
  );

  const dragging = state !== null;

  useEffect(() => {
    if (!dragging) return;

    const move = (event: PointerEvent): void => {
      const at = origin.current;
      if (!at) return;
      const far =
        Math.abs(event.clientX - at.x) > tuning().dragSlop ||
        Math.abs(event.clientY - at.y) > tuning().dragSlop;
      const live = far || (latest.current?.live ?? false);
      if (live && docks(at)) scrollAtEdge(rail, event.clientY);
      // The pointer goes on reporting past the window's edge while its button is held.
      const target: DropTarget = leftTheWindow(event.clientX, event.clientY, viewportNow())
        ? { where: 'outside' }
        : targetFor(event.clientX, event.clientY);

      /*
       * A card already floating follows the pointer as it is dragged; one
       * being lifted off the rail is represented by a ghost until it is
       * dropped. It goes on following while a snap is offered — the card
       * stays under the hand and the indicator shows where releasing would
       * put it, which is the whole question the indicator answers. Past the
       * window's edge it stops, where it opens in a window of its own.
       */
      if (live && at.floating && (target.where === 'float' || target.where === 'snap')) {
        const workspace = workspaceRef.current?.getBoundingClientRect();
        if (workspace && workspace.width > 0 && workspace.height > 0) {
          const grab = at.grab ?? { dx: 0, dy: 0 };
          layout.moveFloat(at.id, {
            x: (event.clientX - grab.dx - workspace.left) / workspace.width,
            y: (event.clientY - grab.dy - workspace.top) / workspace.height
          });
        }
      }

      setState({
        id: at.id,
        x: event.clientX,
        y: event.clientY,
        target,
        live,
        docks: docks(at),
        shape: at.shape,
        size: at.size,
        grab: at.hold
      });
    };

    const finish = (event: PointerEvent): void => {
      const at = origin.current;
      const dragged = latest.current;
      origin.current = null;
      setState(null);
      if (!at || !dragged?.live) return;

      /*
       * Let go past the edge of the client's window: the card opens in a
       * window of its own, its corner where the card's was under the pointer,
       * so it can be left on another monitor. Read from the release itself,
       * since the last move may have been inside. A put-away card's chip has
       * no size to keep and opens at the size the card floats at.
       */
      if (leftTheWindow(event.clientX, event.clientY, viewportNow())) {
        const size =
          at.shape === 'card' && at.size.w > 0 && at.size.h > 0
            ? at.size
            : windowSizeFor(at.id, floatSizeOf(at.id));
        const hold = at.shape === 'card' ? at.hold : { dx: 0, dy: 0 };
        layout.popOut(
          at.id,
          { x: event.screenX - hold.dx, y: event.screenY - hold.dy, ...size },
          at.was ?? undefined
        );
        return;
      }

      if (dragged.target.where === 'lane') {
        layout.dock(at.id, dragged.target.lane, dragged.target.index);
        return;
      }
      if (dragged.target.where === 'grid') {
        const { box, rail: width } = dragged.target;
        if (isConsoleCard(at.id)) {
          layout.placeAll(pushedAside(at.id, box, rail.drawn(), width.columns), width);
          return;
        }
        layout.placeOnRail(at.id, box, rail.drawn(), width);
        return;
      }

      const workspace = workspaceRef.current?.getBoundingClientRect();
      if (!workspace || workspace.width === 0 || workspace.height === 0) return;

      /*
       * Snapped: the box the indicator was drawn as, in the fractions a float
       * is stored in. `lift` is the one call that sets a position and a size
       * together — two writes in one tick read the same stale layout, and the
       * second would find no float to size — and it takes a card that is
       * already floating as readily as one coming off the rail, which is what
       * makes this the same gesture from either side.
       */
      if (dragged.target.where === 'snap') {
        const { box } = dragged.target;
        layout.lift(
          at.id,
          {
            x: (box.x - workspace.left) / workspace.width,
            y: (box.y - workspace.top) / workspace.height
          },
          { w: box.w / workspace.width, h: box.h / workspace.height }
        );
        return;
      }

      // Already floating and released over the console: it has been following
      // the pointer the whole way, so there is nothing left to commit.
      if (at.floating) return;

      // The console floats at the size it stood at, which is never under its floor.
      const kept =
        isConsoleCard(at.id) && at.size.w > 0 && at.size.h > 0
          ? { w: at.size.w / workspace.width, h: at.size.h / workspace.height }
          : undefined;
      layout.lift(
        at.id,
        {
          x: (event.clientX - workspace.left) / workspace.width,
          y: (event.clientY - workspace.top) / workspace.height
        },
        kept
      );
    };

    const cancel = (): void => {
      origin.current = null;
      setState(null);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
    };
    // Keyed on whether a drag is running rather than on the drag itself: the
    // listeners read the live pointer position through refs, so re-registering
    // them on every move would be churn for nothing.
  }, [dragging, layout, rail, targetFor, workspaceRef]);

  // One object for as long as neither half moves: `renderCard` lists this as a
  // dependency, and a fresh object per render rebuilt every card's element on
  // every commit of the window, drag or no drag.
  return useMemo(() => ({ state, begin }), [state, begin]);
}
