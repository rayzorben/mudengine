import { describe, expect, it } from 'vitest';

import { soughtRooms } from '../soughtRooms';
import type { RoomId, WorldRoom } from '../../../shared/world';

const room = (id: string): WorldRoom => {
  const [map, number] = id.split('/').map(Number);
  return { map, room: number } as WorldRoom;
};

describe('soughtRooms', () => {
  const threats: Record<string, string[]> = {
    '6/924': ['barrow wight', 'tortured spirit'],
    '6/862': ['tortured spirit'],
    '6/866': ['barrow wight', 'tortured spirit'],
    '6/850': ['ghoul', 'tortured spirit'],
    '1/1': []
  };
  const asked: string[] = [];
  const threatsIn = (id: RoomId): string[] => {
    asked.push(id);
    return threats[id] ?? [];
  };

  it('is a room whose every monster also waits at the stop', () => {
    const sought = soughtRooms(threatsIn, '6/924');
    expect(sought(room('6/862'))).toBe(true);
    expect(sought(room('6/866'))).toBe(true);
    expect(sought(room('6/850'))).toBe(false);
    expect(sought(room('1/1'))).toBe(false);
  });

  it('reads each room once', () => {
    asked.length = 0;
    const sought = soughtRooms(threatsIn, '6/924');
    const corridor = room('6/862');
    sought(corridor);
    sought(corridor);
    expect(asked).toEqual(['6/924', '6/862']);
  });

  it('is no room where nothing waits at the stop', () => {
    expect(soughtRooms(threatsIn, '1/1')(room('6/862'))).toBe(false);
  });
});
