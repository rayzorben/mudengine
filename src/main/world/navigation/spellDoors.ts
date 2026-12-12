/**
 * The doors a room's own spell opens (format 92). The server casts a room's
 * spell on everyone standing in it each spell tick, and a `remoteaction` the
 * cast's script reaches opens a `Door` outright, whatever its lock, from both
 * sides (`TextBlockPart.cs` `remoteaction`, `Door.OpenDoor`). The Great
 * Pyramid's door floor (Paradigm 12/2002–2051) is spell 700: ten rolls a tick
 * on a table of 53 doors. `mudengine-world` › parts/routing.md.
 */
import { OPPOSITE, type Direction } from '../../../shared/world';
import { parseInstruction } from '../instructions';
import type { LandingRealm } from './scriptLandings';
import { SCRIPT_DEPTH, scriptsOf } from './scriptWays';
import { gatesOf } from './stepGates';
import { linesRun, rollOf, stepsRun, untilUnrun, type TbStep } from './textblock';

/** What a run reads of the realm: its blocks and its spells. */
export type DoorRealm = Pick<LandingRealm, 'blocks' | 'spell'>;

/** A door one cast opens, on the caster's map, and the share of casts that open it. */
export interface OpenedDoor {
  room: number;
  exit: Direction;
  chance: number;
}

/** The share of runs that open each door, keyed `room|exit`. */
type Opened = Map<string, number>;

/** Two runs one after the other: a door either opens. */
function after(first: Opened, second: Opened): Opened {
  for (const [door, chance] of second)
    first.set(door, 1 - (1 - (first.get(door) ?? 0)) * (1 - chance));
  return first;
}

/** One run of several, each at its share: the shares of the runs that open a door, summed. */
function oneOf(runs: ReadonlyArray<{ share: number; opened: Opened }>): Opened {
  const out: Opened = new Map();
  for (const { share, opened } of runs)
    for (const [door, chance] of opened) out.set(door, (out.get(door) ?? 0) + share * chance);
  return out;
}

class Run {
  constructor(private readonly realm: DoorRealm) {}

  steps(steps: readonly TbStep[], depth: number, seen: ReadonlySet<number>): Opened {
    const out: Opened = new Map();
    for (const step of steps) {
      if (step.verb === 'remoteaction') after(out, new Map([[`${step.room}|${step.exit}`, 1]]));
      else if (step.verb === 'random') after(out, this.roll(step.block, depth, seen));
      else if (step.verb === 'cast') after(out, this.cast(step.spell, depth, seen));
    }
    return out;
  }

  /** A roll of 1–100 against the table: the first line whose threshold reaches it runs (`ExecuteRandom`). */
  private roll(id: number, depth: number, seen: ReadonlySet<number>): Opened {
    const block = this.realm.blocks.get(id);
    if (block === undefined || depth >= SCRIPT_DEPTH || seen.has(id)) return new Map();
    const inside = new Set(seen).add(id);
    const runs: Array<{ share: number; opened: Opened }> = [];
    let below = 0;
    for (const line of linesRun(block, 'roll')) {
      const threshold = Math.min(rollOf(line) ?? 0, 100);
      const share = (threshold - below) / 100;
      below = Math.max(below, threshold);
      if (share <= 0) continue;
      const steps = untilUnrun(stepsRun(line, 'roll'));
      // A line behind a condition opens its doors for some and not for others: read as none.
      if (gatesOf(steps).length > 0) continue;
      runs.push({ share, opened: this.steps(steps, depth + 1, inside) });
    }
    return oneOf(runs);
  }

  /** A block run as steps: its first line runs where it asks nothing, and is read as opening nothing where it does. */
  private block(id: number, depth: number, seen: ReadonlySet<number>): Opened {
    const block = this.realm.blocks.get(id);
    if (block === undefined || depth >= SCRIPT_DEPTH || seen.has(id)) return new Map();
    const line = linesRun(block, 'steps')[0];
    if (line === undefined) return new Map();
    const steps = untilUnrun(stepsRun(line, 'steps'));
    if (gatesOf(steps).length > 0) return new Map();
    return this.steps(steps, depth + 1, new Set(seen).add(id));
  }

  /** A spell's scripts, each column run in turn, a column naming several blocks running one of them. */
  cast(id: number, depth: number, seen: ReadonlySet<number>): Opened {
    const spell = this.realm.spell(id);
    if (spell === undefined || depth >= SCRIPT_DEPTH) return new Map();
    const out: Opened = new Map();
    for (const rows of scriptsOf(spell)) {
      after(
        out,
        oneOf(
          rows.map((row) => ({ share: 1 / rows.length, opened: this.block(row, depth + 1, seen) }))
        )
      );
    }
    return out;
  }
}

/** The doors one cast of a spell opens, each at the share of casts that open it. */
export function doorsOpenedBy(spell: number, realm: DoorRealm): OpenedDoor[] {
  return [...new Run(realm).cast(spell, 0, new Set())].map(([door, chance]) => {
    const [room, exit] = door.split('|');
    return { room: Number(room), exit: exit as Direction, chance };
  });
}

/** A built room as the marking reads it: its address, its own spell and its exits. */
interface DoorRoom {
  m: number;
  r: number;
  sp?: number;
  x: Record<string, { m: number; r: number; i?: string; o?: number } | undefined>;
}

/** Shares are written to three places: a tick's share of a door is not known closer. */
const SHARE_PLACES = 1000;

/**
 * Writes `o` on each side of a door a room's own spell opens: the share of
 * ticks that open it for someone standing on that side. A side is marked only
 * in a room casting the same spell, since the spell runs for whoever stands
 * there, and only on an exit the realm calls a plain `Door`: no keyed door is
 * opened this way in either shipped realm.
 */
export function markSpellDoors(
  rooms: ReadonlyArray<Record<string, unknown>>,
  realm: DoorRealm
): void {
  const built = rooms as unknown as readonly DoorRoom[];
  const at = new Map<string, DoorRoom>();
  for (const room of built) at.set(`${room.m}/${room.r}`, room);
  const opened = new Map<number, OpenedDoor[]>();
  /** One side of a door `spell` opens, for whoever stands in `room`: only where that room casts it too. */
  const mark = (
    spell: number,
    room: DoorRoom,
    direction: Direction,
    to: DoorRoom,
    chance: number
  ): void => {
    const exit = room.x[direction];
    if (room.sp !== spell || exit === undefined || exit.m !== to.m || exit.r !== to.r) return;
    if (parseInstruction(exit.i)?.kind !== 'door') return;
    exit.o = Math.max(exit.o ?? 0, Math.round(chance * SHARE_PLACES) / SHARE_PLACES);
  };
  const casting = new Set<string>();
  for (const room of built) {
    if (typeof room.sp !== 'number' || casting.has(`${room.m}|${room.sp}`)) continue;
    casting.add(`${room.m}|${room.sp}`);
    const doors = opened.get(room.sp) ?? doorsOpenedBy(room.sp, realm);
    opened.set(room.sp, doors);
    // The script names a room on the map its caster stands on.
    for (const door of doors) {
      const near = at.get(`${room.m}/${door.room}`);
      const exit = near?.x[door.exit];
      const far = exit === undefined ? undefined : at.get(`${exit.m}/${exit.r}`);
      if (near === undefined || far === undefined || door.chance <= 0) continue;
      mark(room.sp, near, door.exit, far, door.chance);
      mark(room.sp, far, OPPOSITE[door.exit], near, door.chance);
    }
  }
}
