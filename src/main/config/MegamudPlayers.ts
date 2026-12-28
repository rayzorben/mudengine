/**
 * MegaMUD's player list (`PLAYERS.md`), where its Player Details page keeps
 * what each player may ask for with `@` commands. What the boxes become here
 * is `shared/megamudRemotes.ts`.
 *
 * A record is 256 bytes, read from the loader (`0x491c90`), the writer
 * (`0x494640`) and the page's own save (`0x492f60`) of `megamud.exe`
 * 2.1.260808a, which agree: the name at 0 (11 bytes), the options at `0x52`
 * (u32), the Allowed Remote Control boxes at `0x76` (u16).
 */
import fs from 'node:fs';
import path from 'node:path';

import type { MegamudPlayer } from '../../shared/megamudRemotes';
import { mdb2Text, readMdb2 } from './mdb2';

const NAME_SIZE = 11;
const OPTIONS_AT = 0x52;
const REMOTES_AT = 0x76;
/** Its size is what tells a player list from MegaMUD's other tables, which are the same kind of file. */
const RECORD_SIZE = 256;

const PLAYERS_FILE = 'players.md';

/** Every player in a `PLAYERS.md`, or null for a file that is not one. */
export function readMegamudPlayers(bytes: Buffer): MegamudPlayer[] | null {
  const records = readMdb2(bytes);
  if (records === null || records.some((body) => body.length !== RECORD_SIZE)) return null;
  return records.map((body) => ({
    name: mdb2Text(body, 0, NAME_SIZE),
    options: body.readUInt32LE(OPTIONS_AT),
    remotes: body.readUInt16LE(REMOTES_AT)
  }));
}

/** An entry of a folder by name, whatever its case: these files come from Windows. */
async function childOf(folder: string | null, name: string): Promise<string | null> {
  if (folder === null) return null;
  try {
    const found = (await fs.promises.readdir(folder)).find(
      (entry) => entry.toLowerCase() === name.toLowerCase()
    );
    return found === undefined ? null : path.join(folder, found);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * The player lists MegaMUD loads for a character file, in its order: the one
 * it ships, every character's, the BBS's, the character's own. A player in a
 * later one replaces the same player in an earlier one. None for a character
 * file outside a `Chars` folder, as an uploaded one is.
 */
export async function playersFilesFor(iniFile: string, bbs: string | null): Promise<string[]> {
  const chars = path.dirname(iniFile);
  if (path.basename(chars).toLowerCase() !== 'chars') return [];
  const root = path.dirname(chars);
  const own = path.basename(iniFile, path.extname(iniFile));
  const folders = [
    await childOf(root, 'Default'),
    await childOf(chars, 'All'),
    bbs === null ? null : await childOf(await childOf(root, 'BBS'), bbs),
    await childOf(chars, own)
  ];
  const files = await Promise.all(folders.map((folder) => childOf(folder, PLAYERS_FILE)));
  return files.filter((file): file is string => file !== null);
}
