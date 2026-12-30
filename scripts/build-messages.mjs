/**
 * Ship the server's own message table as `resources/world/messages.csv`.
 *
 * GreaterMUD prints almost nothing it composes: a spell landing, a monster's
 * blow, a room command's answer and a text exit's words are rows of its
 * `Messages` table, three lines each (`GreaterMUD.Module/Message.cs` says
 * what the three are per kind). The official realm ships that table as SQL in
 * the server's own repository, and none of the three `.mdb` realm files
 * carries it — so it is converted here, once, and the classifier reads the
 * templates (todo 109, 2026-09-13). Source 2 in `docs/mudplay/00-README.md`'s
 * order: the wire, learned per realm, still outranks it.
 *
 *   node scripts/build-messages.mjs [path/to/Messages.sql] [path/to/realm.zip]
 *
 * `spells` names the spells whose cast prints the row (`Spells.Cast MSG B`,
 * read from `Spells.sql` beside `Messages.sql`, since no `.mdb` carries the
 * column): *You suffer in the desert heat…* is spell 712 landing, and that is
 * how `Wards` knows the desert's spell got through. A row a spell trap prints
 * (`RoomExits.sql`, exit type 24) names the trap's spell the same way.
 *
 * `kind` is what the realm data says references the row — `spell` (a spell's
 * `DescMsg` 115, `StartMsg` 120 or `ConfuseMsg` 101), else what the row's own
 * shape says: `verbs` (a `|`-joined verb table), `commands` (the three words
 * of a text exit), `cast` (a sentence about casting, singing or invoking),
 * `other`. `move` is a row only `Monsters.[Move Msg]` names, read from
 * `Monsters.sql` beside `Messages.sql`: line 1 the room sees the monster
 * enter, line 2 leave, line 3 follow (`Message.cs`, *Movement messages*).
 * `trap` is a row a spell trap prints: line 1 whoever walked into it sees,
 * line 2 the room (`SpellTrapExit.cs`).
 * `monsters` names the monsters whose movement row it is, for the lines that
 * print no `%s` (`As the Champion of Blood falls, …` is the greater hellion's).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { openRealm } = await import('../src/main/world/RealmSource.ts');

const sqlPath =
  process.argv[2] ??
  path.join(
    os.homedir(),
    'Dropbox/Ray/Code/GreaterMUD/GreaterMUD.Database.Data.GMUDOfficial/00_Types/Messages.sql'
  );
const realmPath = process.argv[3] ?? path.resolve('mdb/gmud.zip');
const out = path.resolve('resources/world/messages.csv');

const sql = fs.readFileSync(sqlPath, 'utf8');
const rowRe = /VALUES \((\d+), N'((?:[^']|'')*)', N'((?:[^']|'')*)', N'((?:[^']|'')*)'\)/g;
const rows = [];
for (const m of sql.matchAll(rowRe)) {
  const lines = [m[2], m[3], m[4]].map((x) => x.replace(/''/g, "'").trim());
  if (lines.every((l) => l.length === 0)) continue;
  rows.push({ number: Number(m[1]), lines });
}

/*
 * `Spells.sql` columns, in order: Number, Name, Short Name, Level, Desc 1,
 * Desc 2, Cast MSG A, Cast MSG B, … — the row's message is the eighth.
 */
const castBy = new Map();
const spellsSql = path.join(path.dirname(sqlPath), 'Spells.sql');
const spellRe =
  /VALUES \((\d+), N'(?:[^']|'')*', N'(?:[^']|'')*', -?\d+, N'(?:[^']|'')*', N'(?:[^']|'')*', -?\d+, (\d+),/g;
for (const m of fs.readFileSync(spellsSql, 'utf8').matchAll(spellRe)) {
  const message = Number(m[2]);
  if (message <= 0) continue;
  castBy.set(message, [...(castBy.get(message) ?? []), Number(m[1])]);
}

/*
 * The spells a trapped exit fires, by each message it prints: `RoomExits.sql`'s
 * type 24, whose Para1 is the spell and Para3 and Para4 the two rows. 2618 is
 * the darts, on the wire with Para4; a plain trap (type 9) prints it too, so
 * the row says which spell it may be and not that one landed.
 */
const SPELL_TRAP = 24;
const trapBy = new Map();
const exitsSql = path.join(path.dirname(sqlPath), 'RoomExits.sql');
const exitRe = /VALUES \(\d+, -?\d+, -?\d+, -?\d+, (\d+), (\d+), -?\d+, (\d+), (\d+)\)/g;
for (const m of fs.readFileSync(exitsSql, 'utf8').matchAll(exitRe)) {
  if (Number(m[1]) !== SPELL_TRAP) continue;
  for (const message of [Number(m[3]), Number(m[4])]) {
    if (message <= 0) continue;
    trapBy.set(message, (trapBy.get(message) ?? new Set()).add(Number(m[2])));
  }
}

/*
 * Every message column of every monster row, by the column's name without its
 * slot number: a row any monster names other than as its `Move Msg` is not a
 * movement row (803 is Commander Markus's greeting as well as his walk).
 */
const monsterColumns = new Map();
/** The monsters whose `Move Msg` each row is, by name. */
const movers = new Map();
const monstersSql = path.join(path.dirname(sqlPath), 'Monsters.sql');
const insertRe = /INSERT \[dbo\]\.\[Monsters\] \((.*?)\) VALUES \((.*?)\)\r?\n/g;
const valueRe = /N'(?:[^']|'')*'|[^,\s][^,]*/g;
for (const m of fs.readFileSync(monstersSql, 'utf8').matchAll(insertRe)) {
  const columns = m[1].split(', ').map((c) => c.trim().slice(1, -1));
  const values = m[2].match(valueRe) ?? [];
  if (values.length !== columns.length) continue;
  columns.forEach((column, i) => {
    if (!/(Msg|Txt)( \d)?$/.test(column)) return;
    const id = Number(values[i]);
    if (!Number.isInteger(id) || id <= 0) return;
    const named = monsterColumns.get(id) ?? monsterColumns.set(id, new Set()).get(id);
    named.add(column.replace(/ \d$/, ''));
    if (column === 'Move Msg') {
      const name = values[columns.indexOf('Name')]?.replace(/^N'|'$/g, '').replace(/''/g, "'");
      if (name) movers.set(id, [...new Set([...(movers.get(id) ?? []), name.trim()])]);
    }
  });
}
const moveOnly = (number) => {
  const named = monsterColumns.get(number);
  return named !== undefined && named.size === 1 && named.has('Move Msg');
};

const spellLinked = new Set();
try {
  const realm = openRealm(realmPath);
  const spells = realm.table('Spells');
  for (const row of spells?.rows ?? []) {
    for (let i = 0; i < 10; i += 1) {
      const ability = Number(row[`Abil-${i}`]);
      if (ability === 115 || ability === 120 || ability === 101) {
        spellLinked.add(Number(row[`AbilVal-${i}`]));
      }
    }
  }
  realm.close();
} catch (error) {
  console.error(
    `realm not read (${error instanceof Error ? error.message : error}); kinds by shape only`
  );
}

const kindOf = ({ number, lines }) => {
  if (spellLinked.has(number)) return 'spell';
  if (moveOnly(number)) return 'move';
  if (trapBy.has(number)) return 'trap';
  const [first] = lines;
  if (first.includes('|')) return 'verbs';
  if (/^[a-z][a-z ]*$/.test(first) && lines.every((l) => /^[a-z][a-z ]*$/.test(l) || l === '')) {
    return 'commands';
  }
  if (lines.some((l) => /\b(casts?|sings?|invokes?)\b/.test(l))) return 'cast';
  return 'other';
};

const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
const csv = ['number,kind,line1,line2,line3,spells,monsters'];
for (const row of rows) {
  const kind = kindOf(row);
  const spells = (
    kind === 'trap' ? [...trapBy.get(row.number)] : (castBy.get(row.number) ?? [])
  ).join('|');
  const monsters = kind === 'move' ? quote((movers.get(row.number) ?? []).join('|')) : '';
  csv.push([row.number, kind, ...row.lines.map(quote), spells, monsters].join(','));
}
fs.writeFileSync(out, `${csv.join('\n')}\n`);
const kinds = new Map();
for (const row of rows) kinds.set(kindOf(row), (kinds.get(kindOf(row)) ?? 0) + 1);
console.log(`${rows.length} messages -> ${path.relative(process.cwd(), out)}`);
console.log([...kinds].map(([k, n]) => `${k} ${n}`).join(', '));
console.log(`${rows.filter((row) => castBy.has(row.number)).length} printed by a spell's cast`);
