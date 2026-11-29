/**
 * What a session learned of its realm, as the simulator's `HuntExtra`
 * (`world/huntLoops.ts`): a one-room row for each room timed refilling with
 * no lair, and the refill timed in a lair place's rooms in place of its
 * stated delay. See `mudengine-world` › `parts/hunting.md`.
 */
import {
  isLairGroup,
  REFILL_CREDIT_MINUTES,
  type HuntLair,
  type HuntRules
} from '../../shared/huntData';
import { mobKey, type RoomId } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { BuiltHunt } from '../world/huntIndex';
import { NO_HUNT_EXTRA, type HuntExtra } from '../world/huntLoops';
import { seenLair, type GroundRoom } from '../world/huntOneRoom';

/** A room with no lair that refilled while a character stood in it. */
export interface LearnedRoom {
  readonly room: GroundRoom;
  /** Every monster that came, by `mobKey`, commonest first. */
  readonly names: readonly string[];
  /** The refill as timed, in real seconds; null for an arena not timed often enough yet. */
  readonly seconds: number | null;
  /** The room's stated `Delay`, which an arena states in seconds of the server's clock. */
  readonly delay: number | null;
}

/** What `RoomClocks` holds, read only when `key` has moved. */
export interface HuntLearned {
  /** Moves when a refill is timed or the realm's speed is read anew. */
  readonly key: string;
  /** How many times faster than the server's own clocks the realm runs (`RealmSpeed`). */
  readonly speed: number;
  seen(): readonly LearnedRoom[];
  /** The lair rooms with a timed refill, in real seconds. */
  timed(): ReadonlyMap<RoomId, number>;
}

/**
 * A refill timed on the wire as the `delay` the simulator reads. The timing
 * is real seconds at the realm's speed and the simulator counts minutes of
 * the server's clock, and on GreaterMUD rules takes `REFILL_CREDIT_MINUTES`
 * back off a delay (`huntLair.ts`), which a measurement already has behind
 * it. So the credit is added here, and the refill the simulator counts on is
 * the one timed.
 */
export function timedDelayMinutes(
  seconds: number,
  speed: number,
  rules: HuntRules | undefined
): number {
  // To a twentieth of a minute: a median that moves by a fraction of a second is not another shelf to price.
  const minutes = Math.round(((seconds * speed) / 60) * 20) / 20;
  return rules === 'mmud' ? minutes : minutes + REFILL_CREDIT_MINUTES;
}

/** The delay to price a place on, given the one just timed: `LearnedExtra` answers the one in use until it has moved. */
type Steady = (place: string, minutes: number) => number;
const AS_TIMED: Steady = (_place, minutes) => minutes;

/**
 * The extra for these tables. A monster the tables do not name is left out,
 * and a room left with none is skipped. `steady` is asked for each delay, by
 * the lair place's id or the seen room's address.
 */
export function huntExtraOf(
  tables: Pick<BuiltHunt, 'lairs' | 'monsters' | 'rules'>,
  learned: HuntLearned,
  steady: Steady = AS_TIMED
): HuntExtra {
  const numberOf = new Map<string, number>();
  for (const monster of tables.monsters) {
    const key = mobKey(monster.name);
    // Several rows of one name: the first, as a name alone cannot say which came.
    if (!numberOf.has(key)) numberOf.set(key, monster.n);
  }
  const lairs: HuntLair[] = [];
  for (const seen of learned.seen()) {
    const monsters = seen.names.flatMap((name) => {
      const n = numberOf.get(mobKey(name));
      return n === undefined ? [] : [n];
    });
    if (monsters.length === 0) continue;
    const minutes =
      seen.seconds !== null
        ? timedDelayMinutes(seen.seconds, learned.speed, tables.rules)
        : seen.delay !== null && seen.delay > 0
          ? // An arena's stated seconds are the server's own clock already.
            timedDelayMinutes(seen.delay, 1, tables.rules)
          : null;
    if (minutes !== null) {
      const place = `seen:${seen.room.map}/${seen.room.room}`;
      lairs.push(seenLair(seen.room, monsters, steady(place, minutes)));
    }
  }
  const timed = learned.timed();
  const delays: Record<string, number> = {};
  if (timed.size > 0) {
    for (const lair of tables.lairs) {
      if (!isLairGroup(lair)) continue;
      // The shortest of its rooms' clocks, since a lap takes the first that refills (`RoomClocks.lairClock`).
      let least: number | null = null;
      for (const room of lair.rs) {
        const seconds = timed.get(room);
        if (seconds !== undefined && (least === null || seconds < least)) least = seconds;
      }
      if (least !== null) {
        delays[lair.g] = steady(lair.g, timedDelayMinutes(least, learned.speed, tables.rules));
      }
    }
  }
  return lairs.length === 0 && Object.keys(delays).length === 0 ? NO_HUNT_EXTRA : { lairs, delays };
}

/**
 * One session's extra, made again only when its tables or what it learned
 * moved, so the same object answers. A place keeps the delay it was first
 * priced on until the timed one differs by more than
 * `tuning.hunting.refillMovedShare` of it: a median of a few gaps moves with
 * nearly every new one, and each move is another shelf to price.
 */
export class LearnedExtra {
  private held: { tables: object; key: string; extra: HuntExtra } | null = null;
  /** The delay each place is priced on, in minutes, for the tables held. */
  private inUse = new Map<string, number>();

  of(tables: Pick<BuiltHunt, 'lairs' | 'monsters' | 'rules'>, learned: HuntLearned): HuntExtra {
    if (this.held?.tables !== tables) this.inUse = new Map();
    if (this.held?.tables !== tables || this.held.key !== learned.key) {
      const share = tuning().hunting.refillMovedShare;
      const next = new Map<string, number>();
      const extra = huntExtraOf(tables, learned, (place, minutes) => {
        const was = this.inUse.get(place);
        const use = was !== undefined && Math.abs(minutes - was) <= share * was ? was : minutes;
        next.set(place, use);
        return use;
      });
      this.inUse = next;
      this.held = { tables, key: learned.key, extra };
    }
    return this.held.extra;
  }
}
