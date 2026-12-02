import { describe, expect, it } from 'vitest';

import { listedChoices, SELECT_LISTED } from '../select';

/** A control as the reader needs it: the one attribute, as the dropdown writes it. */
const control = (stated: string | null): Element =>
  ({
    getAttribute: (name: string) => (name === SELECT_LISTED ? stated : null)
  }) as unknown as Element;

describe("a shut dropdown's choices, read off its control", () => {
  it('reads the values and their words as the dropdown states them', () => {
    const stated = JSON.stringify([
      ['hostile', ' Hostile / Aggressive Only '],
      ['all', 'All Monsters']
    ]);
    expect(listedChoices(control(stated))).toEqual([
      ['hostile', 'Hostile / Aggressive Only'],
      ['all', 'All Monsters']
    ]);
  });

  it('names no choices for a control that states none, or one this client did not write', () => {
    expect(listedChoices(null)).toEqual([]);
    expect(listedChoices(control(null))).toEqual([]);
    expect(listedChoices(control('not json'))).toEqual([]);
    expect(listedChoices(control('{"a":1}'))).toEqual([]);
    expect(listedChoices(control('[["only-a-value"],[1,2]]'))).toEqual([]);
  });
});
