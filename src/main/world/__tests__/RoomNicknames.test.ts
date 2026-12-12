import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

import { NicknameShelf, RoomNicknames, type NicknameRooms } from '../RoomNicknames';
import { findRooms, type RoomSearchParts } from '../roomSearch';
import { WorldGraph } from '../WorldGraph';
import {
  asRoomNicknames,
  roomNameFaults,
  statedRoomNames,
  writtenRoomNames,
  type RoomNameRefusal,
  type RoomNickname,
  type StatedRoomName
} from '../../../shared/roomNicknames';
import type { WorldRoom } from '../../../shared/world';

const room = (map: number, number: number, name: string): WorldRoom =>
  ({ map, room: number, name, exits: [] }) as unknown as WorldRoom;

const nickname = (
  over: Partial<RoomNickname> & Pick<RoomNickname, 'code' | 'name'>
): RoomNickname => ({
  room: { name: 'Darkwood Forest', at: { map: 3, room: 784 } },
  stopBefore: false,
  avoid: false,
  hidden: false,
  minLevel: null,
  maxLevel: null,
  area: null,
  ...over
});

const VORTEX = nickname({ code: 'VXDF', name: 'Darkwood Forest Vortex' });
const FORK = nickname({
  code: 'GCSF',
  name: 'Goblin Caves (Slavemaster fork)',
  room: { name: 'Goblin Caves', at: { map: 4, room: 10 } },
  hidden: true
});
const ROOMS = [
  room(3, 784, 'Darkwood Forest'),
  room(3, 785, 'Darkwood Forest'),
  room(4, 10, 'Goblin Caves')
];

const realm = (rooms: readonly WorldRoom[]): NicknameRooms & RoomSearchParts['world'] => ({
  get: (map, number) => rooms.find((each) => each.map === map && each.room === number),
  roomsByName: () => {
    const named = new Map<string, WorldRoom[]>();
    for (const each of rooms) {
      const name = each.name.trim().toLowerCase();
      named.set(name, [...(named.get(name) ?? []), each]);
    }
    return named;
  }
});

describe('MegaMUD room names on a realm', () => {
  const names = new RoomNicknames([VORTEX, FORK], realm(ROOMS));

  it('finds a room by its code, case ignored', () => {
    expect(names.byCode('vxdf')?.room.room).toBe(784);
    expect(names.byCode('VXDF')?.nickname.name).toBe('Darkwood Forest Vortex');
  });

  it('lists a name for a search by its words, and a hidden name only under its code', () => {
    expect(names.byCode('gcsf')?.room.room).toBe(10);
    expect(names.listed.map((each) => [each.named.nickname.code, each.words])).toEqual([
      ['VXDF', ['darkwood', 'forest', 'vortex']]
    ]);
  });

  it('keeps an entry only where the realm has its room under the same name', () => {
    // The positive control above keeps both; here 3/784 is called something else.
    const renamed = new RoomNicknames([VORTEX, FORK], realm([room(3, 784, 'Cave'), ROOMS[2]!]));
    expect(renamed.byCode('vxdf')).toBeNull();
    expect(renamed.size).toBe(1);
  });

  it("keeps an entry where the realm's room has it as Paradigm's name", () => {
    const shop = nickname({
      code: 'MRSS',
      name: 'Main Road Shop, Silver House',
      room: { name: 'Silver Road Shop', at: { map: 15, room: 980 } }
    });
    const printed = room(15, 980, 'Shop Silver House Room');
    const stock = new RoomNicknames(
      [shop],
      realm([{ ...printed, paradigmName: 'Silver Road Shop' }])
    );
    expect(stock.byCode('mrss')?.room.name).toBe('Shop Silver House Room');
    // The same room without Paradigm's name keeps nothing.
    expect(new RoomNicknames([shop], realm([printed])).byCode('mrss')).toBeNull();
  });

  it('names a room by the entry that stops before it, whichever is listed first', () => {
    const plain = nickname({ code: 'VXHS', name: 'Hazy Swamp Vortex' });
    const boss = nickname({ code: 'HSBS', name: 'Swamp Boss', stopBefore: true });
    const both = new RoomNicknames([plain, boss], realm(ROOMS));
    expect(both.nameOf('3/784')?.code).toBe('HSBS');
    // Positive control: with no boss entry the first listed is the name.
    expect(new RoomNicknames([plain], realm(ROOMS)).nameOf('3/784')?.code).toBe('VXHS');
  });

  it('is built once per world, and says how many fit', () => {
    const said: string[] = [];
    const shelf = new NicknameShelf(
      { shipped: () => [VORTEX], own: () => [] },
      {
        fitted: (kept, shipped) => said.push(`${kept}/${shipped}`),
        unfit: (codes) => said.push(`unfit ${codes.join()}`),
        overrides: (codes) => said.push(`over ${codes.join()}`)
      }
    );
    const world = realm(ROOMS);
    expect(shelf.of(world)).toBe(shelf.of(world));
    shelf.of(realm([]));
    expect(said).toEqual(['1/1', '0/1']);
  });
});

describe("the player's own room names", () => {
  const mine = nickname({
    code: 'vxdf',
    name: 'My vortex',
    room: { name: 'Goblin Caves', at: { map: 4, room: 10 } }
  });
  const elsewhere = nickname({
    code: 'FARM',
    name: 'The far farm',
    room: { name: 'Farm', at: { map: 9, room: 9 } }
  });

  it('go in front of the shipped ones, and a code of theirs takes the shipped place', () => {
    const names = new RoomNicknames([VORTEX, FORK], realm(ROOMS), [mine]);
    expect(names.byCode('VXDF')?.nickname.name).toBe('My vortex');
    expect(names.listed.map((each) => each.named.nickname.name)).toEqual(['My vortex']);
    expect(names.nameOf('3/784')).toBeNull();
    expect(names.nameOf('4/10')?.name).toBe('My vortex');
    expect(names.overrides).toEqual(['VXDF']);
    expect(names.shippedKept).toBe(1);
  });

  it('leave out one whose room the realm does not have, which leaves the shipped code', () => {
    const away = nickname({ ...elsewhere, code: 'VXDF' });
    const names = new RoomNicknames([VORTEX], realm(ROOMS), [away]);
    expect(names.unfit).toEqual(['VXDF']);
    expect(names.overrides).toEqual([]);
    // Positive control: the shipped entry of that code answers.
    expect(names.byCode('vxdf')?.nickname.name).toBe('Darkwood Forest Vortex');
  });

  it('are said once per change of the list, and rebuilt when it changes', () => {
    const said: string[] = [];
    let own: RoomNickname[] = [mine, elsewhere];
    const shelf = new NicknameShelf(
      { shipped: () => [VORTEX], own: () => own },
      {
        fitted: (kept, shipped) => said.push(`${kept}/${shipped}`),
        unfit: (codes) => said.push(`unfit ${codes.join()}`),
        overrides: (codes) => said.push(`over ${codes.join()}`)
      }
    );
    const world = realm(ROOMS);
    const first = shelf.of(world);
    own = [{ ...mine }, { ...elsewhere }];
    expect(shelf.of(world)).toBe(first);
    expect(said).toEqual(['0/1', 'unfit FARM', 'over VXDF']);
    own = [];
    expect(shelf.of(world).byCode('vxdf')?.nickname.name).toBe('Darkwood Forest Vortex');
    expect(said).toEqual(['0/1', 'unfit FARM', 'over VXDF']);
  });
});

describe('a room search', () => {
  const world = realm(ROOMS);
  const parts = (
    visited: string[] = [],
    measured: Pick<RoomSearchParts, 'steps' | 'nameRows'> = { steps: null, nameRows: 25 }
  ): RoomSearchParts => ({
    ...measured,
    world,
    nicknames: new RoomNicknames([VORTEX, FORK], world),
    recent: (limit) =>
      visited.map((id) => ({ id, name: 'Darkwood Forest', at: 1, visits: 1 })).slice(0, limit),
    recentShown: 5,
    nicknameRows: 25,
    scoreFloor: 0.35,
    recentWithin: 0.2
  });
  const ids = (query: string, visited?: string[]): string[] =>
    findRooms(query, parts(visited)).map((each) => `${each.map}/${each.room}`);

  it('answers a code and a MegaMUD name with that room first', () => {
    expect(ids('vxdf')[0]).toBe('3/784');
    expect(ids('darkwood forest vortex')).toEqual(['3/784']);
    expect(findRooms('vxdf', parts())[0]?.nickname?.code).toBe('VXDF');
    // The hidden name is found by its code and by nothing it says.
    expect(ids('gcsf')).toEqual(['4/10']);
    expect(ids('slavemaster')).toEqual([]);
  });

  it('lists the realm rows with the MegaMUD ones, each room once', () => {
    expect(ids('darkwood')).toEqual(['3/784', '3/785']);
    expect(ids('darkwood', ['3/785'])).toEqual(['3/785', '3/784']);
  });

  it('carries the MegaMUD name on a row found otherwise', () => {
    const [byAddress] = findRooms('3/784', parts());
    expect(byAddress?.nickname?.code).toBe('VXDF');
    expect(findRooms('3/785', parts())[0]?.nickname).toBeNull();
  });

  it('reads a number then words as a name on that map, and still as a name', () => {
    const roads = realm([
      room(5, 1, 'Old Forest'),
      room(5, 2, '9 Forest Road'),
      room(6, 1, 'Old Forest'),
      room(6, 2, 'Forest Edge')
    ]);
    const on = (query: string): string[] =>
      findRooms(query, { ...parts(), world: roads, nicknames: new RoomNicknames([], roads) }).map(
        (each) => `${each.map}/${each.room}`
      );
    // A name the word starts, then the shorter of the names it only ends or sits in.
    expect(on('forest')).toEqual(['6/2', '5/1', '6/1', '5/2']);
    expect(on('6 forest')).toEqual(['6/2', '6/1']);
    // No map 9 has a forest, so the line is only the name it also is.
    expect(on('9 forest')).toEqual(['5/2']);
    expect(on('6 1')).toEqual(['6/1']);
  });

  describe('by score', () => {
    const banks = realm([
      room(1, 1, 'Bank of Godfrey'),
      room(1, 2, 'Bank'),
      room(1, 3, 'River Bank'),
      room(1, 4, 'Back Room'),
      room(1, 5, 'Bank')
    ]);
    const on = (query: string, visited: string[] = [], steps: [string, number][] = []) =>
      findRooms(query, {
        ...parts(visited, { steps: new Map(steps), nameRows: 25 }),
        world: banks,
        nicknames: new RoomNicknames([], banks)
      }).map((each) => `${each.map}/${each.room}`);

    it('finds a name through a typo, a missing letter and words out of order', () => {
      expect(on('bnk godfry')).toEqual(['1/1']);
      expect(on('godfrey bank')).toEqual(['1/1']);
      expect(on('bank of godfery')).toEqual(['1/1']);
      expect(on('tavern')).toEqual([]);
    });

    it('lists the name typed in full first and a loose match last', () => {
      expect(on('bank')).toEqual(['1/2', '1/5', '1/1', '1/3', '1/4']);
    });

    it('lists equal scores nearest first', () => {
      const steps: [string, number][] = [
        ['1/5', 2],
        ['1/2', 9],
        ['1/4', 1]
      ];
      expect(on('bank', [], steps).slice(0, 2)).toEqual(['1/5', '1/2']);
      // The nearest room of all matches by a typo, and stays last.
      expect(on('bank', [], steps).at(-1)).toBe('1/4');
    });

    it('lists a room walked to before on top only when it scores near the best', () => {
      expect(on('bank', ['1/1'])[0]).toBe('1/1');
      // Walked to and found by its name: the positive control for the line after.
      expect(on('back room', ['1/4'])).toEqual(['1/4']);
      expect(on('bank', ['1/4'])).toEqual(['1/2', '1/5', '1/1', '1/3']);
    });
  });

  describe('once the character is placed', () => {
    const far = realm([
      room(5, 1, 'Old Forest'),
      room(5, 2, 'Old Forest'),
      room(5, 3, 'Old Forest'),
      room(5, 4, 'Old Forest')
    ]);
    // 5/3 is in no sweep: the realm has no way there from where the character stands.
    const steps = new Map([
      ['5/1', 30],
      ['5/2', 3],
      ['5/4', 12]
    ]);
    const found = (visited: string[], nameRows: number, swept: typeof steps | null = steps) =>
      findRooms('forest', {
        ...parts(visited, { steps: swept, nameRows }),
        world: far,
        nicknames: new RoomNicknames([], far)
      }).map((each) => [`${each.map}/${each.room}`, each.steps]);

    it('lists the rooms nearest first, one with no way last, each with its steps', () => {
      expect(found([], 25)).toEqual([
        ['5/2', 3],
        ['5/4', 12],
        ['5/1', 30],
        ['5/3', 'none']
      ]);
    });

    it('keeps the nearest of every match, not of the first few the realm lists', () => {
      expect(found([], 2)).toEqual([
        ['5/2', 3],
        ['5/4', 12]
      ]);
    });

    it('leaves a room walked to before on top, with its steps', () => {
      expect(found(['5/1'], 25).map(([id]) => id)).toEqual(['5/1', '5/2', '5/4', '5/3']);
      expect(found(['5/1'], 25)[0]).toEqual(['5/1', 30]);
    });

    it('says nothing of distance, in the realm order, while the character is unplaced', () => {
      const unplaced = [
        ['5/1', null],
        ['5/2', null],
        ['5/3', null],
        ['5/4', null]
      ];
      expect(found([], 25, null)).toEqual(unplaced);
      // A sweep from a room the realm does not have reaches nothing.
      expect(found([], 25, new Map())).toEqual(unplaced);
    });
  });
});

describe('the shipped room names', () => {
  const file = path.resolve('resources/rooms/megamud.yaml');
  const shipped = asRoomNicknames(
    (parse(fs.readFileSync(file, 'utf8')) as { rooms: unknown }).rooms
  );

  it('is a substantial list that names the Darkwood Forest vortex', () => {
    // 1,583 of ROOMS.md's 1,674 at the time of writing; a floor, not a figure.
    expect(shipped.length).toBeGreaterThan(1_500);
    const vortex = shipped.find((each) => each.code === 'VXDF');
    expect(vortex?.room).toEqual({ name: 'Darkwood Forest', at: { map: 3, room: 784 } });
  });

  it('marks the boss rooms MegaMUD stops before entering', () => {
    expect(shipped.filter((each) => each.stopBefore).length).toBeGreaterThan(150);
  });

  it('names the Main Road gang house shops on stock MajorMUD, where they print another name', () => {
    const stock = new RoomNicknames(shipped, WorldGraph.load('resources/world/majormud.jsonl.gz'));
    expect(stock.byCode('MRSS')?.room).toMatchObject({
      map: 15,
      room: 980,
      name: 'Shop Silver House Room',
      paradigmName: 'Silver Road Shop'
    });
    const roadShops = ['MRSR', 'MRSO', 'MRSY', 'MRGR', 'MRSV', 'MRBL', 'MRSK', 'MRSG', 'MRSW'];
    expect(roadShops.filter((code) => stock.byCode(code) === null)).toEqual([]);
  });
});

describe('reading the room names', () => {
  const entry = (code: string, room: string) => ({ code, name: 'Vortex', room });

  it('keeps the first of a code listed twice and says so', () => {
    const repeated: RoomNameRefusal[] = [];
    const read = asRoomNicknames(
      [
        entry('VXDF', 'Darkwood Forest 3/784'),
        entry('vxdf', 'Cave 7/1'),
        entry('VXHS', 'Hazy Swamp 3/782')
      ],
      (refusal) => repeated.push(refusal)
    );
    expect(read.map((each) => each.room.at)).toEqual([
      { map: 3, room: 784 },
      { map: 3, room: 782 }
    ]);
    expect(repeated).toEqual([{ at: 1, code: 'vxdf', fault: 'repeated' }]);
  });

  it('leaves out an entry with no address, a name or a code, and says which', () => {
    const refused: RoomNameRefusal[] = [];
    expect(
      asRoomNicknames(
        [
          entry('VXDF', 'Darkwood Forest'),
          { code: 'VXHS', room: 'Hazy Swamp 3/782' },
          entry('two words', 'Hazy Swamp 3/782')
        ],
        (refusal) => refused.push(refusal)
      )
    ).toEqual([]);
    expect(refused.map((each) => each.fault)).toEqual(['room', 'name', 'code']);
  });
});

describe('the room names as the settings page edits them', () => {
  const row = (over: Partial<StatedRoomName>): StatedRoomName => ({
    code: '',
    name: '',
    room: '',
    stopBefore: false,
    avoid: false,
    hidden: false,
    minLevel: null,
    maxLevel: null,
    area: null,
    ...over
  });

  it('reads back what it writes, and writes no blank row', () => {
    const rows = [
      row({ code: 'GATE', name: 'Gates', room: 'Town Gates 1/1', stopBefore: true, minLevel: 3 }),
      row({})
    ];
    const written = writtenRoomNames(rows);
    expect(written).toEqual([
      { code: 'GATE', name: 'Gates', room: 'Town Gates 1/1', stopBefore: true, minLevel: 3 }
    ]);
    expect(statedRoomNames(written)).toEqual([rows[0]]);
    expect(asRoomNicknames(written).map((each) => each.code)).toEqual(['GATE']);
  });

  it('finds each refused row by its place, past a blank row', () => {
    const faults = roomNameFaults([
      row({ code: 'GATE', name: 'Gates', room: 'Town Gates 1/1' }),
      row({}),
      row({ code: 'gate', name: 'Again', room: 'Town Gates 1/1' }),
      row({ code: 'HALF', name: 'Half typed' })
    ]);
    expect([...faults]).toEqual([
      [2, 'repeated'],
      [3, 'room']
    ]);
  });
});
