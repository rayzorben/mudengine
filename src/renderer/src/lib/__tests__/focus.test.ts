import { describe, expect, it } from 'vitest';

import {
  caretIsFree,
  clickStrandsCaret,
  describeElement,
  ownsItsEnter,
  type ClickAftermath,
  type KeyTarget
} from '../focus';

const element = (over: Partial<KeyTarget> & { inside?: string[] } = {}): KeyTarget => {
  const inside = over.inside ?? [];
  return {
    tagName: 'BUTTON',
    isContentEditable: false,
    textContent: null,
    getAttribute: () => null,
    closest: (selector) =>
      selector.split(',').some((part) => inside.includes(part.trim())) ? {} : null,
    ...over
  };
};

/* Todo 00: an Enter for the game that went somewhere else says where. */
describe('where a plain Enter went', () => {
  it('leaves a text field, a key-owning surface and a dialog their own Enter', () => {
    expect(ownsItsEnter(element({ tagName: 'INPUT' }))).toBe(true);
    expect(ownsItsEnter(element({ tagName: 'INPUT', type: 'checkbox' }))).toBe(false);
    expect(ownsItsEnter(element({ tagName: 'textarea' }))).toBe(true);
    // A dropdown's control: Enter opens its list.
    expect(
      ownsItsEnter(element({ getAttribute: (name) => (name === 'role' ? 'combobox' : null) }))
    ).toBe(true);
    expect(ownsItsEnter(element({ tagName: 'DIV', isContentEditable: true }))).toBe(true);
    expect(ownsItsEnter(element({ inside: ['[data-owns-keys]'] }))).toBe(true);
    expect(ownsItsEnter(element({ inside: ['[role="dialog"]'] }))).toBe(true);
  });

  it('counts a button on a card as somewhere an Enter went astray', () => {
    expect(ownsItsEnter(element())).toBe(false);
  });

  it('names an element by its label, else a control by its text, else its tag', () => {
    expect(
      describeElement(element({ getAttribute: (name) => (name === 'aria-label' ? 'Walk' : null) }))
    ).toBe('button "Walk"');
    expect(describeElement(element({ textContent: '  Stop\n  moving ' }))).toBe(
      'button "Stop moving"'
    );
    // A card's whole text is not its name.
    expect(describeElement(element({ tagName: 'DIV', textContent: 'a card full of text' }))).toBe(
      'div'
    );
    expect(describeElement(element({ tagName: 'BODY' }))).toBe('body');
  });
});

describe('whether the caret is free to take back', () => {
  const holder = (tagName: string, classes: string[] = []) => ({
    tagName,
    matches: (selector: string) => classes.some((name) => selector === `.${name}`)
  });

  it('is free on the page and on the game view’s layer', () => {
    expect(caretIsFree(null)).toBe(true);
    expect(caretIsFree(holder('BODY'))).toBe(true);
    expect(caretIsFree(holder('DIV', ['gv-root']))).toBe(true);
  });

  it('is held by a field, a button or anything else', () => {
    expect(caretIsFree(holder('INPUT', ['palette-input']))).toBe(false);
    expect(caretIsFree(holder('BUTTON', ['gv-icon-button']))).toBe(false);
  });
});

describe('whether a click left the caret on chrome nobody types in', () => {
  const holding = (tagName: string, inside: string[] = []) => ({
    ...element({ tagName, inside }),
    matches: () => false
  });
  const click = (over: Partial<ClickAftermath> = {}): ClickAftermath => ({
    pointerType: 'mouse',
    button: 0,
    target: element({ tagName: 'DIV', inside: ['.card'] }),
    active: holding('BODY'),
    activeHoldsTarget: true,
    selectionCollapsed: true,
    modalOpen: false,
    ...over
  });

  it('takes it back from the page and from a clicked button', () => {
    // The map card's background (Ray, 2026-12-13): the caret fell to the page.
    expect(clickStrandsCaret(click())).toBe(true);
    expect(clickStrandsCaret(click({ active: null }))).toBe(true);
    expect(clickStrandsCaret(click({ active: holding('BUTTON') }))).toBe(true);
    expect(clickStrandsCaret(click({ active: { ...holding('INPUT'), type: 'checkbox' } }))).toBe(
      true
    );
    // A slide-out's background, outside any control.
    expect(clickStrandsCaret(click({ target: element({ inside: ['[role="dialog"]'] }) }))).toBe(
      true
    );
  });

  it('leaves a field, a list, a dialog and a console their own', () => {
    expect(clickStrandsCaret(click({ active: holding('INPUT') }))).toBe(false);
    expect(clickStrandsCaret(click({ active: holding('DIV', ['[data-owns-keys]']) }))).toBe(false);
    expect(clickStrandsCaret(click({ active: holding('BUTTON', ['[role="dialog"]']) }))).toBe(
      false
    );
    for (const surface of ['[data-owns-keys]', '[data-owns-enter]', '.xterm'])
      expect(clickStrandsCaret(click({ target: element({ inside: [surface] }) }))).toBe(false);
    expect(clickStrandsCaret(click({ target: null }))).toBe(false);
  });

  it('leaves a control the click did not put it on', () => {
    expect(clickStrandsCaret(click({ active: holding('BUTTON'), activeHoldsTarget: false }))).toBe(
      false
    );
  });

  it('keeps it still under a modal, after a selection, and for a tap or a key', () => {
    expect(clickStrandsCaret(click({ modalOpen: true }))).toBe(false);
    expect(clickStrandsCaret(click({ selectionCollapsed: false }))).toBe(false);
    expect(clickStrandsCaret(click({ pointerType: 'touch' }))).toBe(false);
    expect(clickStrandsCaret(click({ pointerType: '' }))).toBe(false);
    expect(clickStrandsCaret(click({ button: 2 }))).toBe(false);
  });
});
