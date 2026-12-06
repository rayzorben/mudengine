import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import {
  calleeOf,
  flaggedCallLines,
  flaggedCalls,
  parsedSource
} from '../../../../shared/__tests__/sources';

/**
 * No effect hands back what a scroll call returned.
 *
 * React calls whatever an effect returns as its cleanup. Chrome 150 (July
 * 2026) made `scrollIntoView`, `scroll`, `scrollTo` and `scrollBy` return a
 * Promise, so `useLayoutEffect(() => el.scrollIntoView(), [x])` handed React
 * a Promise, and the next change of `x` threw "is not a function". The phone's
 * Chat page did this on every filter tap (2026-12-05). Electron 33 is Chrome
 * 130, where the calls return `undefined`, so the desktop window never showed
 * it, and TypeScript's DOM types still say `void`.
 */
const SCROLLS = new Set(['scroll', 'scrollBy', 'scrollIntoView', 'scrollTo']);
const EFFECTS = new Set(['useEffect', 'useLayoutEffect']);

describe('an effect', () => {
  it('never returns a scroll call as its cleanup', () => {
    // The positive control: the detector flags the shape it is for and
    // passes the braced one, so an empty list below means something.
    const probe = parsedSource(
      'probe.tsx',
      [
        'useLayoutEffect(() => end.current?.scrollIntoView({ block: "end" }), [x]);',
        'useEffect(() => { end.current?.scrollIntoView(); }, [x]);',
        'React.useEffect(() => window.scrollTo(0, 0), []);'
      ].join('\n')
    );
    expect(flaggedCallLines(probe, returnsScroll)).toEqual([1, 3]);

    expect(flaggedCalls(path.resolve('src/renderer/src'), 'Effect(', returnsScroll)).toEqual([]);
  });
});

/** Whether a call is an effect whose unbraced arrow body is a scroll call. */
function returnsScroll(call: ts.CallExpression): boolean {
  if (!EFFECTS.has(calleeOf(call) ?? '')) return false;
  const effect = call.arguments[0];
  return (
    effect !== undefined &&
    ts.isArrowFunction(effect) &&
    ts.isCallExpression(effect.body) &&
    SCROLLS.has(calleeOf(effect.body) ?? '')
  );
}
