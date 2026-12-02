import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import { describedRoom, type DescribedRoomPort } from '../DescribedRoom';
import type { Direction, RoomId, WorldRoom } from '../../../shared/world';

/*
 * The Crypt's Stone Hallway on stock MajorMUD, where Yang's client could not
 * place itself (OCI, 2026-12-02): a corridor of namesakes, 1/1037 with exits
 * north and south, and the dead end 1/1038 with north alone.
 */
const NAME = 'Crypt, Stone Hallway';

function hall(room: number, exits: Direction[], name = NAME): WorldRoom {
  return {
    map: 1,
    room,
    name,
    exits: exits.map((direction) => ({ direction, map: 1, room: 0, requirement: null }))
  } as unknown as WorldRoom;
}

function rig(rooms: WorldRoom[], over: Partial<DescribedRoomPort> = {}) {
  const notices: string[] = [];
  const byId = new Map(rooms.map((room) => [`${room.map}/${room.room}` as RoomId, room]));
  const port: DescribedRoomPort = {
    world: () => ({ byId: (id) => byId.get(id) }),
    here: () => '1/1038' as RoomId,
    // The engine's sweep: every room in reach but the one stood in, until one is taken.
    nearestRoom: (want) => {
      const taken = [...byId.keys()].filter((id) => id !== '1/1038').find(want);
      return taken === undefined ? null : { steps: [], cost: 0, blocked: false };
    },
    rooms: () => 15,
    notice: (message) => notices.push(message),
    ...over
  };
  return { port, notices };
}

describe('the room a @where answer with no address stands for', () => {
  it('is the one room in reach with the name and the exits', () => {
    const { port, notices } = rig([hall(1037, ['n', 's']), hall(1038, ['n'])]);
    expect(describedRoom(port, 'Yang', NAME, ['n', 's'])).toBe('1/1037');
    expect(notices).toEqual([]);
  });

  it('is this character’s own room when that is the one that fits', () => {
    const { port } = rig([hall(1037, ['n', 's']), hall(1038, ['n'])]);
    expect(describedRoom(port, 'Yang', NAME.toUpperCase(), ['n'])).toBe('1/1038');
  });

  it('is none of several that fit, and names them', () => {
    const { port, notices } = rig([
      hall(1036, ['n', 's']),
      hall(1037, ['n', 's']),
      hall(1038, ['n'])
    ]);
    expect(describedRoom(port, 'Yang', NAME, ['n', 's'])).toBeNull();
    expect(notices).toEqual([
      t('session.remotes.describedSeveral', {
        who: 'Yang',
        room: NAME,
        candidates: '1/1036, 1/1037'
      })
    ]);
  });

  it('reads an answer with no exits by the name alone', () => {
    const { port } = rig([hall(1037, ['n', 's'], 'Crypt, Lower Level'), hall(1038, ['n'])]);
    expect(describedRoom(port, 'Yang', 'Crypt, Lower Level', null)).toBe('1/1037');
  });

  it('says so when no room in reach fits', () => {
    const { port, notices } = rig([hall(1037, ['n', 's']), hall(1038, ['n'])]);
    expect(describedRoom(port, 'Yang', NAME, ['e', 'w'])).toBeNull();
    expect(notices).toEqual([
      t('session.remotes.describedNowhere', { who: 'Yang', room: NAME, rooms: 15 })
    ]);
  });

  // The positive control is the first case, on the same rooms.
  it('finds nothing with no world database, while unplaced or with Walk Back Up To at 0, and says which', () => {
    const cases: Array<[Partial<DescribedRoomPort>, string]> = [
      [{ world: () => undefined }, 'session.remotes.describedNoWorld'],
      [{ here: () => null }, 'session.remotes.describedUnplaced'],
      [{ rooms: () => 0 }, 'session.remotes.describedNoWalkBack']
    ];
    for (const [over, key] of cases) {
      const { port, notices } = rig([hall(1037, ['n', 's']), hall(1038, ['n'])], over);
      expect(describedRoom(port, 'Yang', NAME, ['n', 's'])).toBeNull();
      expect(notices).toEqual([t(key, { who: 'Yang', room: NAME })]);
    }
  });
});
