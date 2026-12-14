import { describe, expect, it } from 'vitest';

import { WorldGraph } from '../WorldGraph';

/*
 * The shipped MajorMUD world: `iron key` is the troll's (338), Inquisitor
 * Fulgore's (1532) and the inquisitor's (1945), and Marble Passage under the
 * graveyard wants 338 (2026-12-13, a ring listing `iron key` walled the door).
 */
const shipped = WorldGraph.load('resources/world/majormud.jsonl.gz');

describe('a key name several rows share', () => {
  it('names no row carried and keeps every row it may be', () => {
    const ring = [{ name: 'iron key' }];
    expect(shipped.packRows(ring).rows).toEqual([]);
    expect(shipped.packRows(ring).maybeRows).toEqual([338, 1532, 1945]);
  });

  it('keeps nothing for a name that is one row', () => {
    const ring = [{ name: 'bone key' }];
    expect(shipped.packRows(ring).rows).toHaveLength(1);
    expect(shipped.packRows(ring).maybeRows).toEqual([]);
  });
});
