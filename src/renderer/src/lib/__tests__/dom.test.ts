import { describe, expect, it } from 'vitest';

import { isElement, isHtmlElement, watchSize } from '../dom';

/*
 * The suite runs with no DOM, which is the case these answer for: a node of
 * another window is no instance of this window's classes, so each is known by
 * what the node says of itself.
 */
const XHTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';

describe('a node drawn in another window', () => {
  it('is an element by its node type', () => {
    expect(isElement({ nodeType: 1, namespaceURI: SVG })).toBe(true);
    expect(isElement({ nodeType: 3 })).toBe(false);
    expect(isElement(null)).toBe(false);
    expect(isElement('div')).toBe(false);
    // A point a right-click landed on, and a measured box.
    expect(isElement({ x: 4, y: 9 })).toBe(false);
  });

  it('is an HTML element by its namespace, which a room on a map is not', () => {
    expect(isHtmlElement({ nodeType: 1, namespaceURI: XHTML })).toBe(true);
    expect(isHtmlElement({ nodeType: 1, namespaceURI: SVG })).toBe(false);
    expect(isHtmlElement({ box: {}, within: {} })).toBe(false);
  });
});

describe('watching an element for a change of size', () => {
  class FakeObserver {
    static made: FakeObserver[] = [];
    watched: unknown[] = [];
    stopped = false;
    constructor(readonly changed: () => void) {
      FakeObserver.made.push(this);
    }
    observe(element: unknown): void {
      this.watched.push(element);
    }
    disconnect(): void {
      this.stopped = true;
    }
  }
  const viewWith = (observer: unknown) => ({ ResizeObserver: observer });
  const elementIn = (view: unknown) =>
    ({ nodeType: 1, ownerDocument: { defaultView: view } }) as unknown as Element;

  it('uses the observer of the window each element is drawn in, one per window', () => {
    FakeObserver.made = [];
    const main = viewWith(FakeObserver);
    const card = viewWith(FakeObserver);
    const a = elementIn(main);
    const b = elementIn(card);
    const c = elementIn(card);
    let changes = 0;
    const stop = watchSize([a, null, b, c], () => (changes += 1));

    expect(FakeObserver.made).toHaveLength(2);
    expect(FakeObserver.made[0]!.watched).toEqual([a]);
    expect(FakeObserver.made[1]!.watched).toEqual([b, c]);
    FakeObserver.made[1]!.changed();
    expect(changes).toBe(1);

    stop();
    expect(FakeObserver.made.every((each) => each.stopped)).toBe(true);
  });

  it('watches nothing in a window that has no observer', () => {
    FakeObserver.made = [];
    const stop = watchSize([elementIn(viewWith(undefined))], () => undefined);
    expect(FakeObserver.made).toHaveLength(0);
    stop();
  });
});
