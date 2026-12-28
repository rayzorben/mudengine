import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { playersFilesFor, readMegamudPlayers } from '../MegamudPlayers';
import { mdb2File, playersFile } from './mdb2Fixture';
import { readMdb2 } from '../mdb2';

describe('an MDB2 file', () => {
  it('gives every record whole and in key order, joining the two parts of a long one', () => {
    const long = Buffer.from(Array.from({ length: 256 }, (_, at) => at));
    const short = Buffer.from('short');
    const read = readMdb2(
      mdb2File([
        { key: 'soul', body: long },
        { key: 'ardren', body: short }
      ])
    );
    expect(read?.map((body) => body.toString('hex'))).toEqual([
      short.toString('hex'),
      long.toString('hex')
    ]);
  });

  it('is null for anything else, and for pages that do not hold together', () => {
    expect(readMdb2(Buffer.from('[MegaMud]\r\n'))).toBeNull();
    expect(readMdb2(Buffer.alloc(4096))).toBeNull();
    const file = mdb2File([{ key: 'soul', body: Buffer.from('x') }]);
    const cut = file.subarray(0, file.length - 1024);
    expect(readMdb2(cut)).toBeNull();
    // A page whose next is itself is not read for ever.
    const round = Buffer.from(file);
    round.writeUInt16LE(2, file.length - 1024 + 8);
    expect(readMdb2(round)).toBeNull();
    const long = Buffer.from(file);
    long[file.length - 1024 + 12] = 255;
    long.writeUInt16LE(9, file.length - 1024 + 2);
    expect(readMdb2(long)).toBeNull();
  });
});

describe('a MegaMUD player list', () => {
  it('gives each player and the boxes ticked, and nobody MegaMUD has deleted', () => {
    const bytes = playersFile(
      [
        { name: 'Soul', options: 0x30, remotes: 0x205 },
        { name: 'Ardren', remotes: 0x1000 }
      ],
      { name: 'Rend', remotes: 0x3fff }
    );
    expect(bytes.includes('Rend')).toBe(true);
    expect(readMegamudPlayers(bytes)).toEqual([
      { name: 'Ardren', options: 0, remotes: 0x1000 },
      { name: 'Soul', options: 0x30, remotes: 0x205 }
    ]);
  });

  it('is read as MegaMUD 2.1 wrote it, without the player deleted there', () => {
    // Saved by `megamud.exe` 2.1.260808a on 2026-12-27 after Rend was removed on its Players page.
    const bytes = fs.readFileSync(path.join(__dirname, 'fixtures', 'megamud-players.mdb2'));
    expect(bytes.includes('Rend')).toBe(true);
    expect(readMegamudPlayers(bytes)).toEqual([
      { name: 'Ardren', options: 0x11, remotes: 0x3f77 },
      { name: 'Soul', options: 0x34, remotes: 0x215 },
      { name: 'Yang', options: 0x21, remotes: 0x62 }
    ]);
  });

  // The sizes of MegaMUD's races, spells, items, monsters and paths.
  it.each([87, 158, 200, 211, 263])('is not a table of %i-byte records', (size) => {
    expect(readMegamudPlayers(mdb2File([{ key: 'a', body: Buffer.alloc(size, 65) }]))).toBeNull();
  });
});

describe('the player lists a character file has', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'megamud-players-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const put = (...at: string[]): string => {
    const file = path.join(root, ...at);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    return file;
  };

  it('are the shipped one, every character’s, the BBS’s and its own, whatever their case', async () => {
    const ini = put('Chars', 'Rayzor.ini');
    const own = put('Chars', 'Rayzor', 'PLAYERS.md');
    const all = put('Chars', 'All', 'Players.md');
    const bbs = put('BBS', 'Paradigm Game 1 PVE', 'PLAYERS.MD');
    const shipped = put('Default', 'players.md');
    put('BBS', 'Another', 'PLAYERS.MD');
    put('Chars', 'Yang', 'PLAYERS.md');
    expect(await playersFilesFor(ini, 'paradigm game 1 pve')).toEqual([shipped, all, bbs, own]);
    expect(await playersFilesFor(ini, null)).toEqual([shipped, all, own]);
  });

  it('are none outside a Chars folder, or for a BBS name that is a path', async () => {
    const loose = put('uploads', 'Rayzor.ini');
    put('Default', 'players.md');
    expect(await playersFilesFor(loose, null)).toEqual([]);
    const ini = put('mega', 'Chars', 'Rayzor.ini');
    put('mega', 'BBS', 'x', 'players.md');
    expect(await playersFilesFor(ini, '../../Default')).toEqual([]);
  });
});
