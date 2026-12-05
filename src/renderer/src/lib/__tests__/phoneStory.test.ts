import { describe, expect, it } from 'vitest';

import type { Block } from '@shared/blocks';
import { storyOf, told, type StoryEntry } from '../phoneStory';

const LIMIT = 12;

const block = (
  type: Block['type'],
  text: string,
  groups: Record<string, string> = {},
  seq = 1
): Pick<Block, 'seq' | 'at' | 'type' | 'groups' | 'text'> => ({
  seq,
  at: 1000,
  type,
  groups,
  text
});

describe('storyOf', () => {
  it('keeps a blow on the character with its damage, in the words the server printed', () => {
    const text = 'small wraith casts agony on you for 26 damage!';
    expect(storyOf(block('mob-hits', text, { damage: '26' }))).toEqual({
      seq: 1,
      at: 1000,
      kind: 'struck',
      text,
      amount: 26
    });
  });

  it('reads experience and coins as amounts', () => {
    expect(
      storyOf(block('user-gain-experience', 'You gain 18200 experience.', { exp: '18200' }))?.amount
    ).toBe(18200);
    expect(
      storyOf(block('user-gets-coins', 'You picked up 42 gold crowns', { count: '42' }))?.kind
    ).toBe('coins');
  });

  it('leaves out what another player picks up, and lines that are not a story', () => {
    expect(storyOf(block('player-gets', 'Kit picks up a torch.', { player: 'Kit' }))).toBeNull();
    expect(storyOf(block('player-gets', 'You took a torch.'))?.kind).toBe('item');
    expect(storyOf(block('room-exits', 'Obvious exits: north'))).toBeNull();
  });

  it('drops a blow whose damage cannot be read', () => {
    expect(storyOf(block('user-takes-damage', 'You take some damage!'))).toBeNull();
  });
});

describe('told', () => {
  it('puts the newest first and keeps at most the limit', () => {
    const entry = (seq: number): StoryEntry => ({
      seq,
      at: seq,
      kind: 'rest',
      text: '',
      amount: null
    });
    let story: StoryEntry[] = [];
    for (let seq = 1; seq <= LIMIT + 5; seq += 1) story = told(story, entry(seq), LIMIT);
    expect(story).toHaveLength(LIMIT);
    expect(story[0]?.seq).toBe(LIMIT + 5);
  });
});
