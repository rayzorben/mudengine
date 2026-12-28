/**
 * An MDB2 file as MegaMUD lays one out (`config/mdb2.ts`), for the tests that
 * read one: a root over its leaves, 256-byte records in two parts, and a page
 * MegaMUD has freed with an old record still in it.
 */
const PAGE = 1024;
const LEAVES_START = 2;
/** The first part's size in the files MegaMUD ships (`PATHS.md`), with an 11-letter key. */
const PART_ROOM = 247;

const page = (level: number, child: number, next: number, prev: number, records: Buffer[]) => {
  const out = Buffer.alloc(PAGE);
  const used = records.reduce((sum, record) => sum + record.length, 0);
  [level, records.length, PAGE - 12 - used, child, next, prev].forEach((word, at) =>
    out.writeUInt16LE(word, at * 2)
  );
  Buffer.concat(records).copy(out, 12);
  return out;
};

const record = (key: string, part: number, body: Buffer): Buffer => {
  const rest = Buffer.concat([Buffer.from([1]), Buffer.from(`${key}\0`), Buffer.alloc(4)]);
  const whole = Buffer.concat([rest, Buffer.from([part]), body]);
  return Buffer.concat([Buffer.from([whole.length]), whole]);
};

const parts = (key: string, body: Buffer): Buffer[] => {
  const room = PART_ROOM - key.length;
  return body.length <= room
    ? [record(key, 0x80, body)]
    : [record(key, 0, body.subarray(0, room)), record(key, 0x81, body.subarray(room))];
};

/** The file, one record a leaf; `freed` is a record left on a page nothing points at. */
export function mdb2File(
  records: readonly { key: string; body: Buffer }[],
  freed?: { key: string; body: Buffer }
): Buffer {
  const sorted = [...records].sort((a, b) => (a.key < b.key ? -1 : 1));
  const header = Buffer.alloc(PAGE);
  header.write('MDB2', 0, 'latin1');
  const NONE = 0xffff;
  // References count from the page after the header: 0 is the root, 1 the freed page.
  const leaves = sorted.map(({ key, body }, at) =>
    page(
      0,
      0,
      at + 1 < sorted.length ? LEAVES_START + at + 1 : NONE,
      at === 0 ? NONE : LEAVES_START + at - 1,
      parts(key, body)
    )
  );
  if (leaves.length === 0) leaves.push(page(0, 0, NONE, NONE, []));
  const children = sorted.slice(1).map((_each, at) => {
    const ref = Buffer.alloc(2);
    ref.writeUInt16LE(LEAVES_START + at + 1);
    // An index entry names the last key of the leaf before the one it points at.
    return record(sorted[at]!.key, sorted[at]!.body.length > PART_ROOM ? 0x81 : 0x80, ref);
  });
  header.writeUInt16LE(0, 4);
  header.writeUInt16LE(1, 16);
  header.writeUInt16LE(1 + leaves.length, 20);
  return Buffer.concat([
    header,
    page(1, LEAVES_START, NONE, NONE, children),
    page(0, 0, NONE, NONE, freed === undefined ? [] : parts(freed.key, freed.body)),
    ...leaves
  ]);
}

/** One player of a `PLAYERS.md`: the option boxes and the remote control boxes. */
export interface FixturePlayer {
  name: string;
  options?: number;
  remotes?: number;
}

const playerRecord = ({ name, options = 0, remotes = 0 }: FixturePlayer) => {
  const body = Buffer.alloc(256);
  body.write(name, 0, 10, 'latin1');
  body.writeUInt32LE(options, 0x52);
  body.writeUInt16LE(3, 0x5c);
  body.writeUInt16LE(remotes, 0x76);
  return { key: name, body };
};

export function playersFile(players: readonly FixturePlayer[], freed?: FixturePlayer): Buffer {
  return mdb2File(players.map(playerRecord), freed === undefined ? undefined : playerRecord(freed));
}
