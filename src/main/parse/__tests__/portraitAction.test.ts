/*
 * Todo 20261212-0111-01: the character's own swing plays the attack clip, its own cast the cast
 * clip; nobody else's line plays either. Lines read by the classifier, as they arrive.
 */
import { describe, expect, it } from 'vitest';

import { Classifier } from '../Classifier';
import { ownActionOf } from '../../../shared/portraitAction';

const actionOf = (text: string) => {
  const { block } = new Classifier().classify({
    seq: 1,
    at: 1_700_000_000_000,
    text,
    plain: text,
    terminator: 'newline'
  });
  return ownActionOf(block);
};

describe("a living portrait's clip for a line", () => {
  it("plays the attack clip for the character's own blow or miss", () => {
    expect(actionOf('You slash giant rat for 12 damage!')).toBe('attack');
    expect(actionOf('You swing at giant rat!')).toBe('attack');
    expect(actionOf('You miss giant crab!')).toBe('attack');
    expect(actionOf('Your punch glances off filthbug!')).toBe('attack');
  });

  it("plays the cast clip for the character's own cast, landed, resisted or fizzled", () => {
    expect(actionOf('You cast fireball at giant rat for 20 damage!')).toBe('cast');
    expect(actionOf('You cast major healing on Sir for 20 healing!')).toBe('cast');
    expect(actionOf('You cast mageshield, surrounding yourself in a shimmering field!')).toBe(
      'cast'
    );
    expect(actionOf('You attempt to cast harm at giant rat, but the spell is resisted.')).toBe(
      'cast'
    );
    expect(actionOf('You attempt to cast bless, but fail.')).toBe('cast');
    expect(actionOf('Your spell has no effect on giant rat.')).toBe('cast');
  });

  it("plays nothing for a monster's or another player's line", () => {
    expect(actionOf('The giant rat bites you for 4 damage!')).toBeNull();
    expect(actionOf('Naji casts mend on Naji!')).toBeNull();
    expect(actionOf('Eagle casts greater healing on you!')).toBeNull();
    expect(actionOf('Yang attempted to cast harm, but failed.')).toBeNull();
    expect(actionOf('Grimjaw slashes giant rat for 9 damage!')).toBeNull();
    expect(actionOf('The large lashworm lunges at you!')).toBeNull();
  });
});
