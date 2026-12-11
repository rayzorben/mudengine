import { describe, expect, it } from 'vitest';
import { SneakWait } from '../sneakWait';

const GIVE_UP = 15_000;

describe('You may not sneak right now, by what the room holds', () => {
  it('lets the move go where a monster is here', () => {
    const wait = new SneakWait<string>();
    expect(wait.refused('s', true, 0, GIVE_UP)).toBe('go');
  });

  it('asks again with no monster here, saying so on the first refusal only', () => {
    const wait = new SneakWait<string>();
    expect(wait.refused('s', false, 0, GIVE_UP)).toBe('first');
    expect(wait.refused('s', false, 1_000, GIVE_UP)).toBe('again');
    expect(wait.refused('s', false, GIVE_UP - 1, GIVE_UP)).toBe('again');
  });

  it('is spent once refused for the whole bound, and every move after it goes', () => {
    const wait = new SneakWait<string>();
    wait.refused('s', false, 0, GIVE_UP);
    wait.refused('s', false, 10_000, GIVE_UP);
    expect(wait.refused('s', false, GIVE_UP, GIVE_UP)).toBe('spent');
    expect(wait.refused('s', false, GIVE_UP + 1_000, GIVE_UP)).toBe('go');
    expect(wait.refused('e', false, GIVE_UP * 3, GIVE_UP)).toBe('go');
  });

  it('waits again after spent once an sn is taken or a monster is listed', () => {
    const spend = (): SneakWait<string> => {
      const wait = new SneakWait<string>();
      wait.refused('s', false, 0, GIVE_UP);
      wait.refused('s', false, 10_000, GIVE_UP);
      wait.refused('s', false, GIVE_UP, GIVE_UP);
      return wait;
    };
    const taken = spend();
    taken.forget();
    expect(taken.refused('e', false, GIVE_UP + 1_000, GIVE_UP)).toBe('first');
    const monster = spend();
    expect(monster.refused('e', true, GIVE_UP + 1_000, GIVE_UP)).toBe('go');
    expect(monster.refused('n', false, GIVE_UP + 2_000, GIVE_UP)).toBe('first');
  });

  it('starts again for another move', () => {
    const wait = new SneakWait<string>();
    wait.refused('s', false, 0, GIVE_UP);
    expect(wait.refused('e', false, 14_000, GIVE_UP)).toBe('first');
    expect(wait.refused('e', false, 20_000, GIVE_UP)).toBe('again');
  });

  // The same step object walked on a later lap is not the wait it had then.
  it('starts again for the same move refused long after its last refusal', () => {
    const wait = new SneakWait<string>();
    wait.refused('s', false, 0, GIVE_UP);
    wait.refused('s', false, 1_000, GIVE_UP);
    expect(wait.refused('s', false, 1_000 + GIVE_UP, GIVE_UP)).toBe('first');
  });

  it('forgets the wait a monster ended', () => {
    const wait = new SneakWait<string>();
    wait.refused('s', false, 0, GIVE_UP);
    wait.refused('s', true, 1_000, GIVE_UP);
    expect(wait.refused('s', false, 2_000, GIVE_UP)).toBe('first');
  });
});
