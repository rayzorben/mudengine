import { act, createElement, Fragment } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import CardFault from '../CardFault';
import { ErrorBoundary } from '../ErrorBoundary';
import { mount } from '../../hooks/__tests__/mount';

/*
 * Brakkle's Combat Stats card threw on a tally from an older build and took
 * the whole window, rail included, with it. A card that throws is drawn
 * broken in its own place and the cards beside it stay.
 */
const probe = mount();
afterEach(() => probe.unmount());

let broken = true;
function Stats() {
  if (broken) throw new TypeError('ranges is undefined');
  return createElement('p', { 'data-drawn': 'stats' });
}

function draw() {
  const fault = (message: string, retry: () => void) =>
    createElement(CardFault, { chrome: {}, id: 'stats', message, retry });
  probe.render(
    createElement(
      Fragment,
      null,
      createElement(ErrorBoundary, { fallback: fault, children: createElement(Stats) }),
      createElement('p', { 'data-drawn': 'room' })
    )
  );
}

const drawn = (what: string) =>
  probe.root().findAll((node) => node.props?.['data-drawn'] === what).length;

describe('a card that throws while drawing', () => {
  it('says so in its own place, leaves the card beside it, and draws again when asked', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    broken = true;
    draw();
    const alert = probe.root().find((node) => node.props?.['role'] === 'alert');
    expect(alert.findByType('pre').props['children']).toBe('ranges is undefined');
    expect(drawn('room')).toBe(1);
    expect(drawn('stats')).toBe(0);

    broken = false;
    act(() => alert.findByType('button').props['onClick']());
    draw();
    expect(drawn('stats')).toBe(1);
    expect(probe.root().findAll((node) => node.props?.['role'] === 'alert')).toEqual([]);
  });
});
