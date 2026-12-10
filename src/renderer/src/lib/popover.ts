import { documentOf, isHtmlElement } from './dom';
import type { Box, Size } from './menu';
import { tuning } from './tuning';

/** Which side of what was clicked the panel opens on. */
export type PopoverSide = 'right' | 'left' | 'below' | 'above' | 'over';

export interface PopoverPlacement {
  top: number;
  left: number;
  side: PopoverSide;
}

/**
 * Where a slide-out lands, given what was clicked and how big the panel is.
 *
 * Somebody clicked a *name* and wants to read about it, then put it away: the
 * panel belongs beside the name so the eye does not have to travel, and it
 * must not cover the thing it was opened from. So the sides are tried in a
 * fixed order — right, left, below, above — and the first one with room wins.
 * Right first because the rail is at the right of the console and the console
 * is the wide thing: a panel opening leftward from a rail card lands over the
 * game, which is the one place it should go last.
 *
 * `over` is the last resort, for a window too small for any side: the panel is
 * centred on the anchor and clamped into the window, and the caller animates
 * it as a fade rather than a slide because there is no edge to slide from.
 *
 * Pure, so the edge cases are tested rather than discovered: an anchor at the
 * window's edge, a panel taller than the window, a zero-size anchor.
 */
export function placePopover(anchor: Box, panel: Size, viewport: Size): PopoverPlacement {
  // Read once for the whole placement, so every comparison below is against
  // the same pair even if the file is saved mid-gesture.
  const { popoverGap: gap, popoverMargin: margin } = tuning();
  const clampTop = (top: number): number =>
    Math.max(margin, Math.min(top, viewport.height - panel.height - margin));
  const clampLeft = (left: number): number =>
    Math.max(margin, Math.min(left, viewport.width - panel.width - margin));

  // Lined up with the anchor's top edge, so a row and its panel read as one.
  const beside = clampTop(anchor.top);
  if (anchor.right + gap + panel.width + margin <= viewport.width) {
    return { top: beside, left: anchor.right + gap, side: 'right' };
  }
  if (anchor.left - gap - panel.width >= margin) {
    return { top: beside, left: anchor.left - gap - panel.width, side: 'left' };
  }

  // Lined up with the anchor's left edge, the way a menu hangs off its button.
  const under = clampLeft(anchor.left);
  if (anchor.bottom + gap + panel.height + margin <= viewport.height) {
    return { top: anchor.bottom + gap, left: under, side: 'below' };
  }
  if (anchor.top - gap - panel.height >= margin) {
    return { top: anchor.top - gap - panel.height, left: under, side: 'above' };
  }

  const middleX = (anchor.left + anchor.right) / 2;
  const middleY = (anchor.top + anchor.bottom) / 2;
  return {
    top: clampTop(middleY - panel.height / 2),
    left: clampLeft(middleX - panel.width / 2),
    side: 'over'
  };
}

/**
 * How wide the panel should be, given where the name it hangs off is.
 *
 * `.popover` was a flat `width: 300px`. On a monster with a sentence to say
 * that turns the value column into one word per line and twenty lines tall,
 * and since the panel caps its own height it then *scrolls* — so the answer
 * somebody clicked for sat below the fold on a screen with room for it three
 * times over. The height was the symptom; the width was the cause.
 *
 * The room available is the room `placePopover` will find, computed the same
 * way from the same numbers, so the two cannot disagree: the wider of the two
 * sides is what a panel that side would get, and the width chosen from it is
 * therefore a width that side still has room for. Where neither side has room
 * for the floor the panel is going below, above or over the anchor instead, and
 * the room there is the window less its margins.
 *
 * Pure, and the same reason `placePopover` is: an anchor hard against either
 * edge, an anchor wider than the window, and a window narrower than the floor
 * are all cases somebody meets and nobody clicks through by hand.
 */
export function popoverWidth(
  anchor: Box,
  viewport: Size,
  range: { min: number; max: number }
): number {
  const { popoverGap: gap, popoverMargin: margin } = tuning();
  // Exactly the two tests `placePopover` makes, rearranged to say how much
  // rather than whether.
  const toTheRight = viewport.width - anchor.right - gap - margin;
  const toTheLeft = anchor.left - gap - margin;
  const beside = Math.max(toTheRight, toTheLeft);
  return beside >= range.min ? widthInRange(beside, range) : centredWidth(viewport, range);
}

function widthInRange(room: number, range: { min: number; max: number }): number {
  return Math.max(range.min, Math.min(room, range.max));
}

/**
 * A panel in the middle of the window, for a name nothing on screen printed: a
 * lookup chosen in the palette. `over`, so it fades in as the last resort does,
 * there being no edge to slide from.
 */
function centrePopover(panel: Size, viewport: Size): PopoverPlacement {
  const { top, left } = clampPanel(
    { top: (viewport.height - panel.height) / 2, left: (viewport.width - panel.width) / 2 },
    panel,
    viewport
  );
  return { top, left, side: 'over' };
}

/** How wide a panel with no side to fit is: the ceiling, or the window less its margins. */
function centredWidth(viewport: Size, range: { min: number; max: number }): number {
  return widthInRange(viewport.width - tuning().popoverMargin * 2, range);
}

/**
 * A panel kept inside the window, whatever it has been dragged or sized to.
 *
 * Used by both gestures and by the window resize a *pinned* panel no longer
 * dismisses on: a pinned panel has stopped being placed against its anchor, so
 * nothing else would stop a window dragged narrower leaving it off screen with
 * no way to reach its own close button. The margin is the same one every
 * placement keeps.
 *
 * A panel larger than the window is pinned to the top-left rather than
 * centred: the controls are in its heading, and the corner that must stay
 * reachable is the one they are in.
 */
export function clampPanel(
  at: { top: number; left: number },
  panel: Size,
  viewport: Size
): { top: number; left: number } {
  const { popoverMargin: margin } = tuning();
  return {
    top: Math.max(margin, Math.min(at.top, viewport.height - panel.height - margin)),
    left: Math.max(margin, Math.min(at.left, viewport.width - panel.width - margin))
  };
}

/**
 * What a panel hangs off, and what scrolling would move it.
 *
 * A control is its own answer: it is an element, so the browser can be asked
 * whether the thing that just scrolled contains it. A word in the console is
 * not — xterm paints cells, so there is no node — and a bare rectangle cannot
 * say what would move it. So a box arrives paired with the element it was
 * measured inside, and the two cannot be separated: a `Box` on its own is not
 * a `PopoverAnchor`.
 *
 * `within` is the element **inside** the scroller, not the scroller itself.
 * For the console that is `.xterm-screen`, so the containment test below reads
 * the same way for both kinds of anchor.
 */
export type PopoverAnchor = HTMLElement | { box: Box; within: HTMLElement };

/**
 * Where a panel opens: beside an anchor, or `centre` when nothing on screen
 * named the thing, which is a lookup chosen in the palette.
 */
export type PopoverSpot = PopoverAnchor | 'centre';

/** Where a panel of this size lands at a spot. */
export function placeAt(spot: PopoverSpot, panel: Size, viewport: Size): PopoverPlacement {
  return spot === 'centre'
    ? centrePopover(panel, viewport)
    : placePopover(anchorRect(spot), panel, viewport);
}

/** How wide a panel at a spot is drawn. */
export function widthAt(
  spot: PopoverSpot,
  viewport: Size,
  range: { min: number; max: number }
): number {
  return spot === 'centre'
    ? centredWidth(viewport, range)
    : popoverWidth(anchorRect(spot), viewport, range);
}

/** Marks a panel a palette lookup opened; `lookupRow` and the click-away rule read it. */
export const LOOKUP_PANEL = 'data-lookup';

/** The smallest box round all of these, or null for none. */
export function boxAround(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null;
  return {
    top: Math.min(...boxes.map((box) => box.top)),
    right: Math.max(...boxes.map((box) => box.right)),
    bottom: Math.max(...boxes.map((box) => box.bottom)),
    left: Math.min(...boxes.map((box) => box.left))
  };
}

/**
 * The box round every panel a palette lookup has open, or null when none is.
 * The next one opens beside the row: right of it, and left of it once the right
 * is full, so a third panel does not land on the first.
 */
export function lookupRow(): PopoverAnchor | null {
  const box = boxAround(
    Array.from(document.querySelectorAll(`.popover[${LOOKUP_PANEL}]`), (panel) =>
      panel.getBoundingClientRect()
    )
  );
  return box === null ? null : { box, within: document.body };
}

/** The anchor's rectangle, however it was given. */
export function anchorRect(anchor: PopoverAnchor): Box {
  return isHtmlElement(anchor) ? anchor.getBoundingClientRect() : anchor.box;
}

/**
 * The body a panel hanging off this spot is drawn on: the body of the window
 * its anchor is in, which for a card in a window of its own is that window's.
 */
export function overlayRoot(spot: PopoverSpot): HTMLElement {
  if (spot === 'centre') return document.body;
  return documentOf(isHtmlElement(spot) ? spot : spot.within).body;
}

/**
 * An element measured now, for a panel laid out after it is gone. `within` is
 * the body because nothing that scrolls encloses a panel or dialog drawn on
 * the portal, so no scroll dismisses what hangs off it.
 */
export function measuredAnchor(element: HTMLElement): PopoverAnchor {
  return { box: element.getBoundingClientRect(), within: documentOf(element).body };
}

/**
 * An anchor that outlives the panel it was clicked in. Panels open one at a
 * time, so a name clicked inside a panel unmounts its own button before the
 * next panel is laid out, and a panel whose anchor is gone is put away or
 * left unplaced.
 */
export function outlastingAnchor(anchor: PopoverAnchor): PopoverAnchor {
  if (!isHtmlElement(anchor) || anchor.closest('.popover') === null) return anchor;
  return measuredAnchor(anchor);
}

/**
 * The part of a DOM node this needs: whether another one sits inside it.
 *
 * Structural rather than `Node`, because the unit suite runs with no DOM at
 * all (`vitest.config.ts` sets `environment: 'node'`) and this decision is the
 * only part of the dismissal path worth testing — the rest is listener
 * plumbing. A real `Node` satisfies it without a cast.
 */
export interface Enclosing {
  contains(inside: Enclosing | null): boolean;
}

/** The element whose scrolling moves the anchor, or null for a fixed point. */
export function anchorNode(anchor: PopoverSpot | { x: number; y: number }): Enclosing | null {
  if (anchor === 'centre') return null;
  if (isHtmlElement(anchor)) return anchor;
  return 'within' in anchor ? anchor.within : null;
}

/**
 * Whether a scroll that just happened actually moved the panel's anchor.
 *
 * **The terminal and the chrome are two surfaces, and a scroll in one is not
 * news in the other.** A `scroll` listener has to be captured at the window to
 * hear scrolling elements at all — scroll does not bubble — so *every*
 * scroller in the client reports here: the rail when a card mounts and the Talk
 * log when somebody speaks. (xterm 6 scrolls the console by redrawing it and
 * fires no DOM scroll.) Dismissing on all of them meant
 * the realm's answer about a clicked item vanished the instant anything
 * arrived — which, in a MUD, is immediately.
 *
 * So a scroll dismisses only when the thing that scrolled encloses the anchor,
 * which is exactly when the anchor has moved on screen. `PopupMenu` already
 * had this rule for the same reason a card mounting used to close a tab's menu
 * under the pointer; this is that rule stated once, for both.
 *
 * A null anchor is a fixed point in the window — a right-click, which is at
 * the pointer and not in any document flow. Nothing scrolling can move it, so
 * nothing scrolling dismisses it; a click elsewhere, Escape or a resize still
 * does.
 */
export function scrollMovesAnchor(scrolled: unknown, anchor: Enclosing | null): boolean {
  if (anchor === null) return false;
  // Anything that cannot answer the containment question is treated as having
  // moved the page — `window` is the one that reaches here, and a scroll of the
  // window moves everything laid out in it. `document` answers for itself.
  if (!isEnclosing(scrolled)) return true;
  return scrolled.contains(anchor);
}

/**
 * Whether a `resize` moved what a popup hangs off: the window, read with
 * `viewportNow`, is no longer the size it was when the popup opened. A
 * `resize` at the same size is ignored: a card's own window fires one at its
 * own size a moment after it opens, which shut the panel opened in it (the
 * smoke, 2026-12-10). A zoom changes the size and still counts.
 */
export function resizedSince(now: Size, since: Size): boolean {
  return now.width !== since.width || now.height !== since.height;
}

function isEnclosing(value: unknown): value is Enclosing {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Enclosing).contains === 'function'
  );
}
