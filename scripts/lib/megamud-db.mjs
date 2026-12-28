/**
 * MegaMUD 2.1's shipped tables, read once by `npm run build:megamud` (todo
 * 817). Nothing at runtime reads these tables. The file format they are in is
 * `src/main/config/mdb2.ts`, which a player's own `PLAYERS.md` is read with too.
 *
 * The layouts come from `megamud.exe` 2.1.260808a, disassembled on 2026-10-16:
 *
 * - **A monster's body** (loader `0x46c690`): u16 id at 0, name at 2 (31
 *   bytes), u32 flags at `0x21`, relationship at `0x25` (2 friend, 3 avoid,
 *   4 enemy, 5 escape, 6 hangup), pre-attack spell at `0x26` and attack spell
 *   at `0x2b` (5 bytes each), their maximum casts at `0x30` and `0x32`.
 * - **A monster's flags**, from the Monster/NPC Details save at `0x46dce0`
 *   (dialog 324 in `MegaRes.dll`, one `BM_GETCHECK` per control): see
 *   `MONSTER_FLAGS`.
 * - **`MESSAGES.md`** is text, CRLF, three lines a record: `name:FLAGS:ACTION:
 *   response`, the sentence, the sentence that ends it (blank when nothing
 *   does). Flags from the Game Message Details save at `0x468f29` (dialog 322):
 *   see `MESSAGE_FLAGS`. The action is the index of the dialog's radio button.
 *
 * What each option means is MegaMUD's help (`MegaMud.chm`,
 * `idh_dlg_mstrinfo.htm` and `idh_dlg_gmsginfo.htm`).
 */

import { mdb2Text, readMdb2 } from '../../src/main/config/mdb2.ts';

/** The Monster/NPC Details options, by bit. Find first and Check if alive mean nothing here. */
export const MONSTER_FLAGS = {
  findFirst: 0x08,
  last: 0x10,
  low: 0x20,
  high: 0x40,
  first: 0x80,
  noBackstab: 0x100,
  notHostile: 0x200,
  checkIfAlive: 0x400,
  stopToKill: 0x800
};

/** The relationship byte. `enemy` is MegaMUD's default for any monster it does not list. */
export const RELATIONSHIPS = { 2: 'friend', 3: 'avoid', 4: 'enemy', 5: 'escape', 6: 'hangup' };

/** Every monster in a `MONSTERS.md`. */
export function readMonsters(bytes) {
  const records = readMdb2(bytes);
  if (records === null) throw new Error('not an MDB2 file');
  return records.map((body) => ({
    id: body.readUInt16LE(0),
    name: mdb2Text(body, 2, 31),
    flags: body.readUInt32LE(0x21) & 0x3fffffff,
    relationship: RELATIONSHIPS[body[0x25]] ?? 'enemy',
    preAttack: { spell: mdb2Text(body, 0x26, 5), times: Math.max(0, body.readInt16LE(0x30)) },
    attack: { spell: mdb2Text(body, 0x2b, 5), times: Math.max(0, body.readInt16LE(0x32)) }
  }));
}

/** The Game Message Details checkboxes, by bit, in this client's words. */
export const MESSAGE_FLAGS = {
  blind: 0x1,
  confused: 0x2,
  poisoned: 0x4,
  'losing-hp': 0x8,
  held: 0x10,
  'attack-prevented': 0x20,
  diseased: 0x40,
  'hp-regen': 0x80,
  'mana-regen': 0x200,
  anywhere: 0x400,
  conversations: 0x800,
  'ends-combat': 0x1000,
  'action-failed': 0x2000,
  chasing: 0x4000,
  disabled: 0x8000
};

/** The Action radio buttons, in dialog order: the file stores the index. */
export const MESSAGE_ACTIONS = ['none', 'look', 'wait', 'rest-hp', 'rest-mana', 'run', 'hang-up'];

const HEADER = /^(.*?):([0-9A-Fa-f]{4}):(\d+):(.*)$/;

/** Every record in a `MESSAGES.md`. A line where a header should be is an error, with its number. */
export function readMessages(text) {
  const lines = text.split('\r\n');
  const out = [];
  for (let at = 0; at + 2 < lines.length; at += 3) {
    const head = HEADER.exec(lines[at]);
    if (head === null) throw new Error(`MESSAGES.md line ${at + 1} is not a record header`);
    const action = MESSAGE_ACTIONS[Number(head[3])];
    if (action === undefined) throw new Error(`MESSAGES.md line ${at + 1}: action ${head[3]}`);
    out.push({
      name: head[1].trim(),
      flags: parseInt(head[2], 16),
      action,
      response: head[4],
      start: lines[at + 1].trim(),
      stop: lines[at + 2].trim()
    });
  }
  return out;
}
