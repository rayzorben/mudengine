import { describe, expect, it, vi } from 'vitest';

import { keptByFields, keptByParts, keptByText, unmoved } from '../keptByParts';

describe('an answer kept by the parts it was asked with', () => {
  it('is computed once for the same parts, and again when one is another object', () => {
    const compute = vi.fn((pack: readonly string[], level: number) => `${pack.length}@${level}`);
    const kept = keptByParts(2, compute);
    const pack = ['torch'];
    expect(kept(pack, 10)).toBe('1@10');
    expect(kept(pack, 10)).toBe('1@10');
    expect(compute).toHaveBeenCalledTimes(1);
    // Equal, and another object: something in it may have moved.
    kept([...pack], 10);
    kept(pack, 11);
    expect(compute).toHaveBeenCalledTimes(3);
  });
});

describe('an answer kept by some fields of one value', () => {
  interface State {
    pack: readonly string[];
    level: number | null;
    health: number;
  }
  type Read = Pick<State, 'pack' | 'level'>;

  it('is computed once while those fields are the same, whatever else of the value moved', () => {
    const compute = vi.fn(
      (state: Read, family: string) => `${state.pack.length}@${state.level} ${family}`
    );
    const kept = keptByFields(2, { pack: true, level: true }, compute);
    const pack = ['torch'];
    const state: State = { pack, level: 10, health: 40 };
    const hurt: State = { ...state, health: 12 };
    const trained: State = { ...state, level: 11 };
    expect(kept(state, 'greatermud')).toBe('1@10 greatermud');
    expect(kept(hurt, 'greatermud')).toBe('1@10 greatermud');
    expect(compute).toHaveBeenCalledTimes(1);
    // A field it reads, then what it was handed beside the value.
    expect(kept(trained, 'greatermud')).toBe('1@11 greatermud');
    expect(kept(state, 'majormud')).toBe('1@10 majormud');
    expect(compute).toHaveBeenCalledTimes(3);
  });

  it('hands the function the fields it is kept by and nothing else', () => {
    const seen: object[] = [];
    const kept = keptByFields(1, { pack: true, level: true }, (state: Read) => {
      seen.push(state);
      return 0;
    });
    kept({ pack: [], level: 3, health: 40 } as State);
    expect(Object.keys(seen[0]!).sort()).toEqual(['level', 'pack']);
  });
});

describe('an answer kept for each spelling', () => {
  it('is computed once for a spelling, and for another spelling on its own', () => {
    const compute = vi.fn((text: string) => text.trim().toLowerCase());
    const kept = keptByText(8, compute);
    expect(kept(' Rusty Sword')).toBe('rusty sword');
    expect(kept(' Rusty Sword')).toBe('rusty sword');
    expect(compute).toHaveBeenCalledTimes(1);
    expect(kept('rusty sword')).toBe('rusty sword');
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('keeps an empty answer as it keeps any other', () => {
    const compute = vi.fn(() => '');
    const kept = keptByText(8, compute);
    expect(kept('the')).toBe('');
    expect(kept('the')).toBe('');
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('is emptied whole at its size, and answers the same after', () => {
    const compute = vi.fn((text: string) => text.toUpperCase());
    const kept = keptByText(2, compute);
    kept('a');
    kept('b');
    // The third spelling empties it, so the first is computed again.
    kept('c');
    expect(kept('a')).toBe('A');
    expect(compute).toHaveBeenCalledTimes(4);
  });
});

describe('a size read as it goes', () => {
  it('works out each of two asked by turns once, and trims to a size that shrank', () => {
    let size = 3;
    const compute = vi.fn((text: string) => text.toUpperCase());
    const kept = keptByParts(() => size, compute);
    for (let turn = 0; turn < 5; turn += 1) for (const text of ['a', 'b']) kept(text);
    expect(compute).toHaveBeenCalledTimes(2);
    kept('c');
    size = 1;
    kept('d');
    kept('d');
    expect(compute).toHaveBeenCalledTimes(4);
    kept('c');
    expect(compute).toHaveBeenCalledTimes(5);
  });
});

describe('a part stated again', () => {
  it('is the object it was where no field moved, and the new one where any did', () => {
    const was = { hp: 10, mana: 5, table: [1, 2] };
    expect(unmoved(was, { ...was })).toBe(was);
    const hurt = { ...was, hp: 9 };
    expect(unmoved(was, hurt)).toBe(hurt);
    // A field that is another object says something may have moved in it.
    const rebuilt = { ...was, table: [1, 2] };
    expect(unmoved(was, rebuilt)).toBe(rebuilt);
  });

  it('is the new one where a field came or went', () => {
    const was: { hp: number; mana?: number } = { hp: 10, mana: 5 };
    const without = { hp: 10 };
    expect(unmoved(was, without)).toBe(without);
    const more = { hp: 10, mana: 5, kai: 1 };
    expect(unmoved<{ hp: number }>(was, more)).toBe(more);
  });
});
