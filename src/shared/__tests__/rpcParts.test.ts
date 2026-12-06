import { describe, expect, it } from 'vitest';

import { asRpcFrame } from '../rpc';
import { cutForParts, PartJoiner } from '../rpcParts';

describe('a long message sent as parts', () => {
  it('leaves one no longer than a part whole', () => {
    expect(cutForParts('abc', 3)).toEqual(['abc']);
  });

  it('is joined again as it was cut, through JSON, whatever the cut lands in', () => {
    // An astral character is two units, so some cut size lands inside it.
    const text = JSON.stringify({ r: `a "quote", a \\ and 🜂 ${'é'.repeat(40)}` });
    for (const chars of [1, 2, 3, 7, 16, 64]) {
      const pieces = cutForParts(text, chars);
      expect(pieces.every((piece) => piece.length <= chars)).toBe(true);
      const joiner = new PartJoiner();
      let whole: string | null = null;
      pieces.forEach((t, index) => {
        expect(whole).toBeNull();
        const wire = JSON.parse(
          JSON.stringify({ k: 'part', n: index + 1, t, more: index < pieces.length - 1 })
        ) as unknown;
        const part = asRpcFrame(wire);
        if (part?.k !== 'part') throw new Error('a part did not parse as one');
        whole = joiner.take(part);
      });
      expect(whole).toBe(text);
    }
  });

  it('holds nothing of a message once cleared', () => {
    const joiner = new PartJoiner();
    expect(joiner.take({ t: 'old', more: true })).toBeNull();
    joiner.clear();
    expect(joiner.take({ t: 'new', more: false })).toBe('new');
  });

  it('refuses a part without its text or its flag', () => {
    expect(asRpcFrame({ k: 'part', n: 1, t: 'x' })).toBeNull();
    expect(asRpcFrame({ k: 'part', n: 1, more: false })).toBeNull();
    expect(asRpcFrame({ k: 'part', t: 'x', more: false })).toBeNull();
  });
});
