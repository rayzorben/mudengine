/**
 * The Watch page's story: the lines worth a glance from someone who is not
 * playing, picked out of the blocks the parser already sends. Each entry is
 * the server's own sentence with a kind to draw it by; nothing is reworded,
 * and a block of any other type is not a story.
 */
import type { Block } from '@shared/blocks';

/** The kinds, the closed list beside its type. */
export const STORY_KINDS = [
  'struck',
  'kill',
  'exp',
  'coins',
  'item',
  'room',
  'arrive',
  'rest',
  'level',
  'death'
] as const;
export type StoryKind = (typeof STORY_KINDS)[number];

export interface StoryEntry {
  seq: number;
  at: number;
  kind: StoryKind;
  /** The line as the server printed it. */
  text: string;
  /** Damage taken, experience gained or coins picked up; null for the rest. */
  amount: number | null;
}

const figure = (value: string | undefined): number | null => {
  const read = Number(value);
  return value !== undefined && Number.isFinite(read) ? read : null;
};

/** The block as a story entry, or null when it is not one. */
export function storyOf(
  block: Pick<Block, 'seq' | 'at' | 'type' | 'groups' | 'text'>
): StoryEntry | null {
  const entry = (kind: StoryKind, amount: number | null = null): StoryEntry => ({
    seq: block.seq,
    at: block.at,
    kind,
    text: block.text,
    amount
  });
  switch (block.type) {
    case 'mob-hits':
    case 'user-takes-damage': {
      const damage = figure(block.groups['damage']);
      return damage === null ? null : entry('struck', damage);
    }
    case 'mob-dies':
      return entry('kill');
    case 'user-gain-experience':
      return entry('exp', figure(block.groups['exp']));
    case 'user-gets-coins':
      return entry('coins', figure(block.groups['count']));
    // Somebody else picking something up is theirs, not this character's story.
    case 'player-gets':
      return block.groups['player'] === undefined ? entry('item') : null;
    case 'room-name':
      return entry('room');
    case 'mob-arrives-room':
    case 'player-arrives-room':
      return entry('arrive');
    case 'user-rests':
      return entry('rest');
    case 'user-levels':
      return entry('level');
    case 'user-dies':
      return entry('death');
    // A chosen few of several hundred types: every other line is not a story.
    default:
      return null;
  }
}

/** The story with one more entry, newest first, at most `limit` long (`view.phoneStoryLimit`). */
export function told(story: readonly StoryEntry[], entry: StoryEntry, limit: number): StoryEntry[] {
  return [entry, ...story.slice(0, Math.max(0, limit - 1))];
}
