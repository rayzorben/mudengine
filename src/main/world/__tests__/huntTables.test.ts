import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

import type { BuiltHunt } from '../huntIndex';
import { residentLair } from '../huntOneRoom';
import { HUNT_FORMAT, huntTablesRead, readHunt } from '../huntTables';

const group = {
  g: '1-1-1',
  name: 'Sewer',
  mobs: [7],
  n: 1,
  delay: 3,
  walk: 2,
  maxes: [[2, 1]],
  delays: [[3, 1]],
  rs: ['1/1'],
  names: ['Sewer'],
  near: []
};
const hunt = (lairs: unknown[]): unknown => ({
  rules: 'gmud',
  classes: [],
  races: [],
  items: [],
  monsters: [],
  spells: {},
  lairs
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-hunt-tables-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const realmFile = (name: string, header: unknown): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, zlib.gzipSync(`${JSON.stringify(header)}\n`));
  return file;
};

describe("the header's hunt tables read back", () => {
  it("keeps a lair group with no kind and a room's own monster with its kind", () => {
    const resident = residentLair({ map: 1, room: 2, name: 'Cellar' }, 9, 2);
    const read = readHunt(JSON.parse(JSON.stringify(hunt([group, resident]))));
    expect(read?.lairs).toEqual([group, resident]);
    expect(read?.lairs[0]).not.toHaveProperty('via');
  });

  it('refuses the whole section for a kind of ground it does not know', () => {
    // Positive control: the same rows with a kind it knows are read.
    expect(readHunt(hunt([group, { ...group, via: 'seen' }]))).not.toBeNull();
    expect(readHunt(hunt([group, { ...group, via: 'wandering' }]))).toBeNull();
    expect(readHunt(hunt([group, { ...group, via: null }]))).toBeNull();
  });

  it('gives no tables for a file converted before their format, and says it is an older one', () => {
    const tables = hunt([group]) as BuiltHunt;
    expect(huntTablesRead(realmFile('now.jsonl.gz', { v: HUNT_FORMAT, hunt: tables }))).toEqual({
      tables,
      old: false
    });
    expect(huntTablesRead(realmFile('old.jsonl.gz', { v: HUNT_FORMAT - 1, hunt: tables }))).toEqual(
      { tables: null, old: true }
    );
    // A database with no `Lairs` table has no tables at any format, and is not an older file.
    expect(huntTablesRead(realmFile('bare.jsonl.gz', { v: HUNT_FORMAT }))).toEqual({
      tables: null,
      old: false
    });
    expect(huntTablesRead(path.join(dir, 'missing.jsonl.gz'))).toEqual({
      tables: null,
      old: false
    });
  });
});
