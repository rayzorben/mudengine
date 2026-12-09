/**
 * A card standing in a window of its own, outside the client's window, so it
 * can be put on another monitor (user, 2026-12-06). The window is a blank one
 * this window opens and draws the card into (`CardWindow`), so the card keeps
 * its state, its callbacks and the one connection to the client; a second
 * copy of the client would be sent every character again. See `mudengine-ui`
 * › `parts/cards.md`, *A card can stand in a window of its own*.
 */
import type { Size } from './menu';
import { sameJson } from '@shared/values';

/** Where a card's own window stands on the desktop and how big its inside is, in screen px. */
export interface ScreenBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The smallest a card's own window is opened or read back, as `MIN_FLOAT` is a float's floor. */
export const MIN_CARD_WINDOW = { w: 200, h: 120 } as const;

/** A box whole numbers of px and no smaller than `MIN_CARD_WINDOW`. */
export function screenBox(box: ScreenBox): ScreenBox {
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: Math.max(MIN_CARD_WINDOW.w, Math.round(box.w)),
    h: Math.max(MIN_CARD_WINDOW.h, Math.round(box.h))
  };
}

/**
 * A stored object's `keys`, each a finite number rounded to a whole one, or
 * null when any is not. Parsed: it comes out of `localStorage`.
 */
export function readWholeNumbers<K extends string>(
  value: unknown,
  keys: readonly K[]
): Record<K, number> | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const out = {} as Record<K, number>;
  for (const key of keys) {
    const each = raw[key];
    if (typeof each !== 'number' || !Number.isFinite(each)) return null;
    out[key] = Math.round(each);
  }
  return out;
}

/** A stored box, or null for anything else. Parsed: it comes out of `localStorage`. */
export function readScreenBox(value: unknown): ScreenBox | null {
  const box = readWholeNumbers(value, ['x', 'y', 'w', 'h']);
  return box === null ? null : screenBox(box);
}

/** The third argument of `window.open` for a window at this box. */
export function windowFeatures(box: ScreenBox): string {
  return `popup=yes,left=${box.x},top=${box.y},width=${box.w},height=${box.h}`;
}

/** Whether a point in client px is outside the window's own area. */
export function leftTheWindow(x: number, y: number, viewport: Size): boolean {
  return x < 0 || y < 0 || x >= viewport.width || y >= viewport.height;
}

/**
 * What the activity log says of an own window: where it opened, that it
 * closed, or that the browser refused to open it and what was shown instead,
 * which for a card is a float over the console.
 */
export function describeOutside(
  box: ScreenBox | 'closed' | 'refused',
  instead = 'floated over the console'
): string {
  if (box === 'closed') return 'own window: closed';
  if (box === 'refused') return `own window: the browser refused it, ${instead}`;
  return `own window: ${box.w}x${box.h} at ${box.x},${box.y}`;
}

/**
 * The size a card's own window opens at when nothing was dragged: the size
 * the card is drawn at now, else the size it floats at, which is fractions
 * of the workspace as measured.
 */
export function windowSizeFor(
  card: string,
  float: { w: number; h: number }
): { w: number; h: number } {
  const drawn = document.querySelector(`[data-card="${card}"]`)?.getBoundingClientRect();
  if (drawn && drawn.width > 0 && drawn.height > 0) return { w: drawn.width, h: drawn.height };
  const workspace = document.querySelector('.workspace')?.getBoundingClientRect();
  return {
    w: float.w * (workspace?.width ?? window.innerWidth),
    h: float.h * (workspace?.height ?? window.innerHeight)
  };
}

/** A window of `size` px centred over this one, for a card sent out by its button. */
export function centredOnThisWindow(size: { w: number; h: number }): ScreenBox {
  return screenBox({
    x: window.screenX + (window.outerWidth - size.w) / 2,
    y: window.screenY + (window.outerHeight - size.h) / 2,
    ...size
  });
}

/** Where a card window is now. */
function boxOf(view: Window): ScreenBox {
  return screenBox({ x: view.screenX, y: view.screenY, w: view.innerWidth, h: view.innerHeight });
}

interface Held {
  view: Window;
  /** Released and not taken again: closed at the next task. */
  leaving: boolean;
  /** Stops the copying of this window's styles into it (`dress`). */
  undress(): void;
}

/** Every card window this window has open, by name. */
const held = new Map<string, Held>();

/** This window is going: its card windows go with it, and stay in the arrangement. */
function closeAll(): void {
  for (const each of held.values()) {
    each.leaving = true;
    each.undress();
    each.view.close();
  }
  held.clear();
}

/**
 * The card window that has the keyboard, or this window. The browser's
 * clipboard answers only the window that has it.
 */
export function focusedView(): Window & typeof globalThis {
  for (const { view } of held.values()) {
    if (!view.closed && view.document.hasFocus()) return view as Window & typeof globalThis;
  }
  return window;
}

/**
 * Copies this window's style sheets and what is set on its `<html>` (the
 * theme, the density, the font tokens) into a card window, and again whenever
 * either changes. Returns what stops it.
 */
function dress(view: Window): () => void {
  const to = view.document;
  const sheets = (): void => {
    for (const old of to.head.querySelectorAll('[data-mirrored]')) old.remove();
    for (const sheet of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
      const copy = to.importNode(sheet, true) as HTMLElement;
      copy.dataset['mirrored'] = '';
      to.head.appendChild(copy);
    }
  };
  const root = (): void => {
    const from = document.documentElement;
    for (const { name } of Array.from(to.documentElement.attributes)) {
      if (!from.hasAttribute(name)) to.documentElement.removeAttribute(name);
    }
    for (const { name, value } of Array.from(from.attributes)) {
      if (to.documentElement.getAttribute(name) !== value) {
        to.documentElement.setAttribute(name, value);
      }
    }
  };
  sheets();
  root();
  const onSheets = new MutationObserver(sheets);
  onSheets.observe(document.head, { childList: true, subtree: true, characterData: true });
  const onRoot = new MutationObserver(root);
  onRoot.observe(document.documentElement, { attributes: true });
  return () => {
    onSheets.disconnect();
    onRoot.disconnect();
  };
}

export interface CardWindowHandle {
  /** The element in the window the card is drawn into. */
  root: HTMLElement;
  /**
   * Gives the window up. It closes unless the same name is opened again
   * before the next task, which is a card moving between two places in
   * React's tree (a change of the shown character) and must not close and
   * reopen the window.
   */
  release(): void;
}

export interface CardWindowEvents {
  /** The player moved or sized the window. */
  moved(box: ScreenBox): void;
  /** The player closed the window. */
  closed(): void;
}

/**
 * Opens the window for a card, or takes the one already open under `name`.
 * Null when the browser refused to open it (a pop-up blocker, with no click
 * behind the ask). `className` is the drawn-into element's: a card is a
 * float, the game view (`GameWindow`) is not.
 */
export function openCardWindow(
  name: string,
  box: ScreenBox,
  events: CardWindowEvents,
  className = 'float card-window'
): CardWindowHandle | null {
  // Asked each time: a listener already there is not added twice.
  window.addEventListener('pagehide', closeAll);
  let entry = held.get(name);
  if (entry === undefined || entry.view.closed) {
    // Closed while it was being given up: nothing is copied into it any more.
    entry?.undress();
    held.delete(name);
    const view = window.open('', name, windowFeatures(box));
    if (view === null) return null;
    // A window by this name left over from before a reload still holds what was drawn in it.
    view.document.head.replaceChildren();
    view.document.body.replaceChildren();
    // Dressed once, for as long as it is open: a card taken again finds it dressed.
    entry = { view, leaving: false, undress: dress(view) };
    held.set(name, entry);
  }
  entry.leaving = false;
  const { view } = entry;
  const kept = entry;

  const root = view.document.createElement('div');
  root.className = className;
  view.document.body.appendChild(root);

  let last = boxOf(view);
  const look = (): void => {
    if (view.closed) return;
    const now = boxOf(view);
    if (sameJson(now, last)) return;
    last = now;
    events.moved(now);
  };
  const gone = (): void => {
    if (kept.leaving || held.get(name) !== kept) return;
    held.delete(name);
    kept.undress();
    events.closed();
  };
  // A move raises no event of its own, so the box is read when the window is
  // sized, takes or loses the keyboard, or the pointer comes back onto it.
  const seen = ['resize', 'focus', 'blur', 'pointerover'] as const;
  for (const each of seen) view.addEventListener(each, look);
  view.addEventListener('pagehide', gone);

  return {
    root,
    release: () => {
      for (const each of seen) view.removeEventListener(each, look);
      view.removeEventListener('pagehide', gone);
      root.remove();
      kept.leaving = true;
      // A task, since React may draw the card's next place in a microtask of
      // its own, and that one has to come first.
      window.setTimeout(() => {
        if (!kept.leaving || held.get(name) !== kept) return;
        held.delete(name);
        kept.undress();
        view.close();
      });
    }
  };
}
