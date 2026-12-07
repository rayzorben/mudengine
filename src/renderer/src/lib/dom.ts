/**
 * Questions about a DOM node that hold in whichever window drew it.
 *
 * A card standing in a window of its own (`lib/cardWindow.ts`) is drawn in
 * that window's document, by this window's code. Each window has its own
 * `HTMLElement`, so `instanceof` against this window's is false for every
 * element of the other; the main window's `ResizeObserver` is not told when
 * one of them changes size (measured in Electron 33, 2026-12-06: the main
 * window's observer fired at `observe` and never again, the card window's own
 * fired on each change); and a listener on this `window` hears nothing
 * pressed there. So code a card can reach asks the node.
 */

const ELEMENT_NODE = 1;
const XHTML = 'http://www.w3.org/1999/xhtml';

/** An element of any window's document. */
export function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && (value as Node).nodeType === ELEMENT_NODE;
}

/** An HTML element (not an SVG one) of any window's document. */
export function isHtmlElement(value: unknown): value is HTMLElement {
  return isElement(value) && value.namespaceURI === XHTML;
}

/** The window a node is drawn in; this one for no node, or one in no window. */
export function viewOf(node: Node | null | undefined): Window & typeof globalThis {
  return node?.ownerDocument?.defaultView ?? window;
}

/** The document a node is drawn in; this window's for no node. */
export function documentOf(node: Node | null | undefined): Document {
  return node?.ownerDocument ?? document;
}

/**
 * Calls `changed` whenever one of these elements changes size, through the
 * observer of the window each is drawn in. Returns what stops it. Does nothing
 * where there is no `ResizeObserver` at all.
 */
export function watchSize(
  elements: readonly (Element | null | undefined)[],
  changed: () => void
): () => void {
  const observers = new Map<Window, ResizeObserver>();
  for (const element of elements) {
    if (!element) continue;
    const view = viewOf(element);
    if (typeof view.ResizeObserver === 'undefined') continue;
    let observer = observers.get(view);
    if (!observer) {
      observer = new view.ResizeObserver(changed);
      observers.set(view, observer);
    }
    observer.observe(element);
  }
  return () => {
    for (const observer of observers.values()) observer.disconnect();
  };
}
