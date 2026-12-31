import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Block } from '../../../shared/blocks';
import { readBoss, type Boss } from '../../../shared/bosses';
import { EMPTY_CHARACTER, type Room, type RoomOccupant } from '../../../shared/character';
import type { MobEntity } from '../../../shared/entities';
import { HOUR_MS } from '../../../shared/values';
import type { WorldMob, WorldRoom } from '../../../shared/world';
import { BossBook } from '../../world/BossBook';
import { BossRecords } from '../BossRecords';

/* Ray, 2026-12-31: every boss seen or killed, where, when, and when it is back. */

const magus = {
  name: 'mind flayer magus',
  regenHours: 9,
  disposition: 'hostile',
  realmTypes: [3]
} as unknown as WorldMob;
const rooms = [{ map: 3, room: 787, name: 'Black Wasteland', exits: [], npcId: 7 }] as WorldRoom[];
const world = {
  everyRoom: () => rooms.values(),
  residentEntities: () => [magus as unknown as MobEntity],
  mob: () => magus,
  mobById: () => magus,
  mobNames: () => [magus.name],
  mobAsPrinted: (name: string) => (name.endsWith(magus.name) ? magus : undefined)
};

const HOME = '3/787';
const START = 1_798_000_000_000;
const mob = (name: string) => ({ name, kind: 'mob', charmed: false }) as RoomOccupant;

let dir = '';
let file = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-bosses-'));
  file = path.join(dir, 'bosses.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function records(kills = new Map<string, number>(), book = new BossBook(file, 'realm')) {
  let now = START;
  const sent = new Map<string, Boss[]>();
  const said: string[] = [];
  const kept = new BossRecords({
    world: () => world,
    book: () => book,
    kills: () => () => Promise.resolve(kills),
    publish: (id, bosses) => sent.set(id, bosses),
    record: (_id, text) => said.push(text),
    now: () => now
  });
  const stand = (id: string, number: number, here: string[], phase = 'in-game') => {
    const room: Room = {
      ...EMPTY_CHARACTER.room,
      map: 3,
      number,
      name: number === 787 ? 'Black Wasteland' : 'Tunnel',
      resolvedBy: 'coordinates',
      confidence: 1,
      ambiguous: 0,
      occupants: here.map(mob)
    };
    kept.saw(id, { phase: phase as 'in-game', room });
  };
  const standing = (id: string) => {
    const boss = sent.get(id)?.[0];
    return boss === undefined ? null : readBoss(boss, now);
  };
  return {
    kept,
    book,
    sent,
    said,
    stand,
    standing,
    kill: (id: string, by: string) =>
      kept.fought(id, {
        at: now,
        mob: 'big mind flayer magus',
        killed: true,
        room: HOME,
        roomName: 'Black Wasteland',
        killingBlow: by
      }),
    at: (ms: number) => {
      now = START + ms;
    }
  };
}

describe('the bosses seen and killed', () => {
  it('reads one seen, killed, and back', () => {
    const r = records();
    r.stand('festus', 787, ['big mind flayer magus', 'mind flayer']);
    expect(r.standing('festus')).toMatchObject({ standing: 'alive', due: null });

    r.at(60_000);
    r.kill('festus', 'festus');
    expect(r.standing('festus')).toMatchObject({
      standing: 'down',
      due: START + 60_000 + 9 * HOUR_MS
    });

    r.at(60_000 + 9 * HOUR_MS);
    expect(r.standing('festus')).toMatchObject({ standing: 'up' });
    expect(r.sent.get('festus')?.[0]?.events.map((event) => event.kind)).toEqual([
      'killed',
      'seen'
    ]);
  });

  it('tells every character on the realm, and keeps a kill two of them shared as one', () => {
    const r = records();
    r.stand('festus', 787, ['mind flayer magus']);
    r.stand('cretin', 787, ['mind flayer magus']);
    r.at(30_000);
    r.kill('festus', 'cretin');
    r.at(31_000);
    r.kill('cretin', 'cretin');
    // The room as pushed once more before the server takes it off the list.
    r.stand('festus', 787, ['mind flayer magus']);
    expect(r.standing('cretin')?.standing).toBe('down');
    expect(r.sent.get('cretin')?.[0]?.events.filter((e) => e.kind === 'killed')).toHaveLength(1);
  });

  it('notes one missing from its room on the way in, but not one it has down', () => {
    const r = records();
    r.stand('festus', 787, []);
    expect(r.standing('festus')).toMatchObject({ standing: 'gone', due: START + 9 * HOUR_MS });

    const killed = records(new Map(), new BossBook(path.join(dir, 'other.json'), 'realm'));
    killed.stand('festus', 787, ['mind flayer magus']);
    killed.at(10_000);
    killed.kill('festus', 'festus');
    killed.stand('festus', 1, []);
    killed.at(HOUR_MS);
    killed.stand('festus', 787, []);
    expect(killed.standing('festus')?.standing).toBe('down');
    expect(killed.said).toHaveLength(2);
  });

  it('notes it missing again once the first look is a regen time old, and says it once a look', () => {
    const r = records();
    r.stand('festus', 787, []);
    r.at(HOUR_MS);
    r.stand('festus', 1, []);
    r.stand('festus', 787, []);
    expect(r.said).toHaveLength(1);
    r.at(12 * HOUR_MS);
    r.stand('festus', 1, []);
    r.stand('festus', 787, []);
    expect(r.said).toHaveLength(2);
    expect(r.standing('festus')).toMatchObject({ standing: 'gone', due: START + 21 * HOUR_MS });
  });

  it('keeps the kill while two characters each stand with one of the name', () => {
    const r = records();
    r.stand('festus', 787, ['mind flayer magus']);
    r.kill('festus', 'festus');
    for (let n = 1; n <= 12; n += 1) {
      r.at(HOUR_MS + n * 1000);
      r.stand('festus', 1, ['mind flayer magus']);
      r.stand('cretin', 2, ['mind flayer magus']);
    }
    const events = r.sent.get('cretin')?.[0]?.events ?? [];
    expect(events.map((event) => event.kind).sort()).toEqual(['killed', 'seen', 'seen', 'seen']);
  });

  it('takes a kill from the line it dies with, and the killer from the fight settled later', () => {
    const r = records();
    r.stand('festus', 787, ['mind flayer magus']);
    r.at(10_000);
    r.kept.heard('festus', {
      type: 'mob-dies',
      groups: { mob: 'big mind flayer magus' },
      at: START + 10_000
    } as unknown as Block);
    expect(r.standing('festus')?.standing).toBe('down');
    r.at(5 * 60_000);
    r.kill('festus', 'cretin');
    expect(r.standing('festus')?.killed).toMatchObject({
      at: START + 10_000,
      room: HOME,
      by: 'cretin'
    });
    expect(r.said.filter((line) => line.startsWith('boss killed'))).toHaveLength(1);
  });

  it('sees nothing in the room a closed connection left on the card', () => {
    const r = records();
    r.stand('festus', 787, ['mind flayer magus'], 'unknown');
    expect(r.sent.size).toBe(1);
    expect(r.sent.get('festus')).toEqual([]);
    r.stand('festus', 787, ['mind flayer magus']);
    expect(r.sent.get('festus')).toHaveLength(1);
  });

  it('starts from the fight log, and keeps the record across a launch', async () => {
    const r = records(new Map([['mind flayer magus', START - HOUR_MS]]));
    r.stand('festus', 1, []);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.standing('festus')).toMatchObject({ standing: 'down', due: START + 8 * HOUR_MS });
    r.book.close();
    await expect
      .poll(() => new BossBook(file, 'realm').of('mind flayer magus'))
      .toMatchObject([{ kind: 'killed', at: START - HOUR_MS, room: null }]);
  });
});
