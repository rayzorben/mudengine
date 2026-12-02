import { describe, expect, it } from 'vitest';

import { wayTyped } from '../typedWay';
import type { WorldRoom } from '../world';

/* The Carved Shaft's opening in shape: an exit, a worded exit, and `jump down` into the desert. */
const room: Pick<WorldRoom, 'exits' | 'commands'> = {
  exits: [
    { direction: 'n', map: 12, room: 2453, requirement: null },
    {
      direction: 'e',
      map: 12,
      room: 2455,
      requirement: { kind: 'text', raw: 'Text: go crimson', commands: ['go crimson'] }
    }
  ],
  commands: [{ say: ['jump down', 'leap down'], to: '12/1081' }, { say: ['pray'] }]
};

describe('the way a typed line takes', () => {
  it('reads a direction, short or spelled out, as the exit that way', () => {
    expect(wayTyped(room, 'n')).toEqual({ exit: room.exits[0] });
    expect(wayTyped(room, ' North ')).toEqual({ exit: room.exits[0] });
  });

  it('reads an exit’s own words as that exit', () => {
    expect(wayTyped(room, 'go  crimson')).toEqual({ exit: room.exits[1] });
  });

  it('reads a room command that moves whoever says it', () => {
    expect(wayTyped(room, 'Jump Down')).toEqual({ command: room.commands?.[0] });
  });

  it('is nothing for a direction with no exit, a command that moves nobody, or any other line', () => {
    expect(wayTyped(room, 's')).toBeNull();
    expect(wayTyped(room, 'pray')).toBeNull();
    expect(wayTyped(room, 'get all')).toBeNull();
    expect(wayTyped(room, '')).toBeNull();
  });
});
