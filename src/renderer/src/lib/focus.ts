import type { MouseEvent } from 'react';

import { takesText } from './history';

/**
 * Stops a click from taking the caret out of the terminal.
 *
 * The terminal is where focus lives (docs/ui-design.md §3.6), and a surface
 * that takes no typed input must never move it. Chrome that is *clickable* is
 * still not chrome that is *typed into*: switching a card to its second face or
 * picking a room off the map is a mouse action, and afterwards the next thing
 * the player types must still reach the game.
 *
 * Preventing the default on `mousedown` is what does it — the click still
 * happens, the button simply never receives focus. Keyboard focus is untouched,
 * so anything reachable by Tab stays reachable and still shows a focus ring;
 * this only refuses the *mouse's* attempt to park the caret on chrome.
 *
 * Spelled once and shared, because the alternative is remembering it per
 * control, and the ones that get forgotten are the ones that quietly swallow a
 * keystroke — which in this game can cost a character.
 *
 * **Never on a control whose `mousedown` default is the interaction itself.**
 * This works on a button because a button's `mousedown` default is *only* the
 * focus move, so refusing it costs nothing. A native `<select>` opened its
 * popup on that same default, and with `keepFocus` the loop picker held every
 * loop the character had and clicking it showed none of them. The client's
 * dropdown (`Select`) needs none: its list takes the caret while open, and a
 * card in the rail hands the caret back to the game through `onClosed`.
 */
export function keepFocus(event: MouseEvent): void {
  event.preventDefault();
}

/** The dialog control holding the caret, for a dialog about to be drawn over it; null outside one. */
export function dialogCaret(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active.closest('[role="dialog"]') !== null
    ? active
    : null;
}

/** Hands the caret back to the dialog that asked (`dialogCaret`) while it is still up, else on. */
export function handCaretBack(opener: HTMLElement | null, returnFocus: () => void): void {
  if (opener?.isConnected === true) window.requestAnimationFrame(() => opener.focus());
  else returnFocus();
}

/**
 * Whether nothing in the chrome holds the caret: the page itself, or the game
 * view's command layer, which `returnFocus` gives it to when nothing else
 * does. A dialog taking the caret back after the window returns asks this
 * first, as `App`'s window focus does, so a field the player was in keeps it.
 */
export function caretIsFree(
  active: { tagName: string; matches(selector: string): boolean } | null
): boolean {
  return active === null || active.tagName.toUpperCase() === 'BODY' || active.matches('.gv-root');
}

/** What `clickStrandsCaret` reads of a finished click and the page after it. */
export interface ClickAftermath {
  pointerType: string;
  button: number;
  /** Where the click landed. */
  target: KeyTarget | null;
  /** What holds the caret a frame later. */
  active: (KeyTarget & { matches(selector: string): boolean }) | null;
  /** Whether that holder is the element clicked or encloses it: the click put it there. */
  activeHoldsTarget: boolean;
  selectionCollapsed: boolean;
  modalOpen: boolean;
}

/**
 * Whether a mouse click left the caret somewhere that takes no typed input
 * (Ray, 2026-12-13): a card's bare background drops it on the page, and a
 * button without `keepFocus` keeps it, so the next Enter never reached the
 * game. A checkbox takes no typed input either. A click inside a surface
 * that owns its keys or a console is that surface's own, and a dialog's
 * controls keep the caret they take; a modal open anywhere, or text just
 * selected for a copy, keeps it where it is.
 */
export function clickStrandsCaret(click: ClickAftermath): boolean {
  if (click.pointerType !== 'mouse' || click.button !== 0) return false;
  if (click.modalOpen || !click.selectionCollapsed || click.target === null) return false;
  if (click.target.closest('[data-owns-keys], [data-owns-enter], .xterm') !== null) return false;
  // A slide-out's bare background drops the caret on the page as a card's does.
  if (caretIsFree(click.active)) return true;
  return click.active !== null && click.activeHoldsTarget && !ownsItsEnter(click.active);
}

/** What `ownsItsEnter` and `describeElement` read of an element. */
export interface KeyTarget {
  tagName: string;
  /** An `<input>`'s type. Absent for anything else. */
  type?: string | undefined;
  isContentEditable: boolean;
  textContent: string | null;
  closest(selector: string): unknown;
  getAttribute(name: string): string | null;
}

/**
 * Whether chrome outside the console takes a plain Enter as its own: a text
 * field (a checkbox is none), a dropdown's control (Enter opens its list), a
 * surface marked `data-owns-keys`, or anything inside a dialog. The game
 * view's command layer is `data-owns-enter`: Enter opens its console, and
 * every other key it leaves to the bindings (todo 140).
 * Anything else holding the caret is somewhere an Enter for the game went
 * astray (todo 00).
 */
export function ownsItsEnter(target: KeyTarget): boolean {
  return (
    takesText(target) ||
    target.getAttribute('role') === 'combobox' ||
    target.closest('[data-owns-keys], [data-owns-enter], [role="dialog"]') !== null
  );
}

/**
 * An element as a sentence names it: its tag, and its label where it has one.
 * Text is read only off a control, whose text is its name; a focused card or
 * scroller would have its whole contents built into a string to keep forty
 * characters of it.
 */
export function describeElement(target: KeyTarget): string {
  const control = ['BUTTON', 'A', 'LABEL', 'SUMMARY'].includes(target.tagName.toUpperCase());
  const label = (
    target.getAttribute('aria-label') ??
    target.getAttribute('title') ??
    (control ? target.textContent : null) ??
    ''
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  const tag = target.tagName.toLowerCase();
  return label.length > 0 ? `${tag} "${label}"` : tag;
}
