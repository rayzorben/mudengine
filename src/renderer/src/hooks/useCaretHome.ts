/**
 * Brings the caret back to the game when nothing in the chrome is typed into:
 * when the window comes back with the caret on the page, and a frame after a
 * mouse click that left it on a card's background or a clicked button
 * (`clickStrandsCaret`). A field the player was in keeps it in both cases.
 * The rules are `mudengine-ui` › `parts/input.md`.
 */
import { useEffect } from 'react';

import { caretIsFree, clickStrandsCaret, type ClickAftermath } from '../lib/focus';

export function useCaretHome(returnFocus: () => void): void {
  useEffect(() => {
    const onWindowFocus = (): void => {
      if (caretIsFree(document.activeElement)) returnFocus();
    };
    const onClick = (event: MouseEvent): void => {
      // A browser that sends a plain MouseEvent counts a real press in `detail`.
      const pointerType =
        event instanceof PointerEvent ? event.pointerType : event.detail > 0 ? 'mouse' : '';
      const target = event.target instanceof Element ? event.target : null;
      // A frame on, so a menu or dialog the click opened has taken the caret first.
      window.requestAnimationFrame(() => {
        const active = document.activeElement;
        const aftermath = {
          pointerType,
          button: event.button,
          target: target === null ? null : asKeyTarget(target),
          active: active === null ? null : asKeyTarget(active),
          activeHoldsTarget: active !== null && target !== null && holds(active, target),
          selectionCollapsed: window.getSelection()?.isCollapsed ?? true,
          modalOpen: document.querySelector('[aria-modal="true"]') !== null
        };
        if (clickStrandsCaret(aftermath)) returnFocus();
      });
    };
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('click', onClick);
    };
  }, [returnFocus]);
}

/** An SVG element has no `isContentEditable`; it is never a text field. */
function asKeyTarget(element: Element): NonNullable<ClickAftermath['active']> {
  return {
    tagName: element.tagName,
    type: element instanceof HTMLInputElement ? element.type : undefined,
    isContentEditable: element instanceof HTMLElement && element.isContentEditable,
    // Read only if asked: the page's whole text is never wanted.
    get textContent() {
      return element.textContent;
    },
    closest: (selector) => element.closest(selector),
    getAttribute: (name) => element.getAttribute(name),
    matches: (selector) => element.matches(selector)
  };
}

/** The click put the caret there: on the element, or on the field a clicked label names. */
function holds(active: Element, target: Element): boolean {
  return active.contains(target) || target.closest('label')?.control === active;
}
