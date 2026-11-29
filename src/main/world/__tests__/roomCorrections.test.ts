import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  correctedSource,
  correctRooms,
  parseRoomCorrections,
  ROOM_CORRECTIONS_FILE
} from '../roomCorrections';
import type { RealmSource, RealmTable } from '../RealmSource';

const SHIPPED = path.resolve(__dirname, '../../../../resources/world');

const ONYX = 'Action#2 [on the E exit of room 12/2227]: push onyx, move onyx';
const PEARL = 'Action#2 [on the W exit of room 12/2227]: push pearl, move pearl';

const table = (rows: Record<string, unknown>[]): RealmTable => ({
  name: 'Rooms',
  columns: ['Map Number', 'Room Number', 'Name', 'E', 'D'],
  rows
});

describe('room corrections', () => {
  const corrections = parseRoomCorrections(
    `map,room,name,column,was,now,evidence\n12,2231,"Crumbling Temple, Dais",E,"${ONYX}","${PEARL}",why\n`
  );
  const dais = {
    'Map Number': 12,
    'Room Number': 2231,
    Name: 'Crumbling Temple, Dais',
    E: ONYX,
    D: ONYX
  };

  it('replaces the named cell where room, name and exported text match', () => {
    const [row] = correctRooms(table([dais]), corrections).rows;
    expect(row).toMatchObject({ E: PEARL, D: ONYX });
    expect(dais.E).toBe(ONYX);
  });

  it('leaves a row whose name or cell differs, as another realm or a fixed export has it', () => {
    const renamed = { ...dais, Name: 'Throne Room' };
    const fixed = { ...dais, E: 'Action#2 [on the W exit of room 12/2227]: push opal' };
    const rows = correctRooms(table([renamed, fixed]), corrections).rows;
    expect(rows[0]).toBe(renamed);
    expect(rows[1]).toBe(fixed);
  });

  it('corrects the Rooms table of a source and passes every other table through', () => {
    const monsters: RealmTable = { name: 'Monsters', columns: ['Number'], rows: [{ Number: 1 }] };
    const inner: RealmSource = {
      path: 'pmud.mdb',
      kind: 'mdb',
      tableNames: () => ['Rooms', 'Monsters'],
      table: (name) => (name === 'Rooms' ? table([dais]) : name === 'Monsters' ? monsters : null),
      close: () => undefined
    };
    const source = correctedSource(inner, corrections);
    expect(source.table('Rooms')?.rows[0]).toMatchObject({ E: PEARL });
    expect(source.table('Monsters')).toBe(monsters);
    expect(source.table('Shops')).toBeNull();
  });

  it('gives the shipped Paradigm world all six levers of 12/2227 west', () => {
    const shipped = parseRoomCorrections(
      fs.readFileSync(path.join(SHIPPED, ROOM_CORRECTIONS_FILE), 'utf8')
    );
    expect(shipped.size).toBeGreaterThan(0);
    const line = zlib
      .gunzipSync(fs.readFileSync(path.join(SHIPPED, 'paradigm.jsonl.gz')))
      .toString('utf8')
      .split('\n')
      .find((each) => each.startsWith('{"m":12,"r":2227,'));
    const room = JSON.parse(line ?? '{}') as {
      x: { w: { a?: { say: string[] }[] } };
    };
    expect(room.x.w.a?.map((act) => act.say[0])).toEqual([
      'push ruby',
      'push pearl',
      'push emerald',
      'push topaz',
      'push sapphire',
      'push amethyst'
    ]);
  });
});
