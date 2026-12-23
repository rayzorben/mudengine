/**
 * The walk's time to its destination for the route card (mockup B, the user,
 * 2026-12-22): the rooms ahead weighed once on the route worker, then folded
 * into running, fighting and resting on main at every step, at the walk's own
 * pace and with this character's fight record. One weighing is out at a time,
 * and an answer for a walk that has ended is dropped. With no worker there is
 * no estimate and the card counts down from the walk's average. See
 * `mudengine-automation` › parts/walking.md › *The time to the destination*.
 */
import { estimateArrival, type ArrivalEstimate, type RoomOnTheWay } from '../../shared/arrival';
import { errorMessage } from '../../shared/values';
import type { WalkerProgress, WalkOwed } from '../../shared/walk';
import type { RoomId } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { ArrivalReading } from '../world/arrivalRead';
import { WalkPace } from './WalkPace';

/** Where the rooms are weighed and the monsters timed. */
export interface ArrivalSources {
  /** The rooms weighed off main's thread; a sentence saying why not where nothing can weigh them. */
  weigh(rooms: RoomId[], reading: ArrivalReading): Promise<RoomOnTheWay[] | string>;
  /** How long a fight with each monster ran on this character's record, where one was timed. */
  fightMs(names: readonly string[]): Promise<ReadonlyMap<string, number>>;
}

export interface ArrivalParts extends ArrivalSources {
  /** The character as it stands, or null while worldless (`Errands.arrivalFigures`). */
  reading(): ArrivalReading | null;
  /** An answer came back and moved the estimate: the walk is pushed again. */
  changed(): void;
  /** Why the walk has no estimate, or what failed, for the session's record. */
  record(message: string): void;
  now?: () => number;
}

/** The walk as the push builds it, before its estimate is joined in. */
type WalkSansEstimate = WalkerProgress & WalkOwed;

export class ArrivalReads {
  private estimate: ArrivalEstimate | null = null;
  private readonly rooms = new Map<RoomId, RoomOnTheWay>();
  private fightMs: ReadonlyMap<string, number> = new Map();
  private readonly pace = new WalkPace();
  private latest: WalkSansEstimate | null = null;
  /** The walk the rooms are for, moved on when one ends, so a late answer is dropped. */
  private walk = 0;
  private weighing = false;
  /** The walk nothing could weigh: not asked again until the next. */
  private unweighable: number | null = null;
  /** The latest record read asked, so an older answer landing after it is dropped. */
  private fightsAsked = 0;
  private key = '';

  constructor(private readonly parts: ArrivalParts) {}

  /**
   * The estimate for the walk as it is about to be pushed (`WalkPush`): made
   * again when a step, a hold or the way changed, so the push carries it.
   * Repeated for the same walk it is the same answer, and nothing is pushed
   * from here; only an answer coming back pushes (`changed`).
   */
  estimateFor(progress: WalkSansEstimate): ArrivalEstimate | null {
    if (progress.status !== 'walking') {
      this.end();
      return null;
    }
    const fought = this.latest?.hold === 'fight' && progress.hold !== 'fight';
    this.pace.observe(progress.done, progress.hold, this.now());
    this.latest = progress;
    // A fight that ended has a new time on the record.
    if (fought) this.readFights();
    this.refresh();
    return this.estimate;
  }

  /** The estimate made again where the walk moved; whether it was. */
  private refresh(): boolean {
    const progress = this.latest;
    if (progress === null || this.unweighable === this.walk) return false;
    const reading = this.parts.reading();
    if (reading === null) return false;
    const ahead = progress.path.slice(1);
    const hereId = progress.hold === 'fight' ? (progress.path[0] ?? null) : null;
    const missing = (hereId === null ? ahead : [hereId, ...ahead]).filter(
      (room) => !this.rooms.has(room)
    );
    if (missing.length > 0) {
      this.weigh(missing, reading);
      return false;
    }
    const key = `${progress.done}|${progress.hold}|${ahead.length}|${ahead.at(-1)}`;
    if (key === this.key) return false;
    this.key = key;
    const { stepMs, roundSeconds, fights, health } = reading;
    const {
      roundsLikely,
      roundsLow,
      arrivalRounds,
      joinSteps,
      unknownRoundsLow: low,
      unknownRoundsLikely: likely,
      unknownRoundsHigh: high
    } = tuning().arrival;
    const unknownRounds = { low, likely, high };
    const room = (id: RoomId): RoomOnTheWay => this.rooms.get(id)!;
    this.estimate = {
      madeAt: this.now(),
      ...estimateArrival(ahead.map(room), hereId === null ? null : room(hereId), {
        stepMs: this.pace.stepMs ?? stepMs,
        roundSeconds,
        fights,
        fightMs: this.fightMs,
        health,
        shares: { roundsLikely, roundsLow, unknownRounds, arrivalRounds, joinSteps }
      })
    };
    return true;
  }

  /** An answer came back: the estimate made again, and the walk pushed where it moved. */
  private answered(): void {
    if (this.refresh()) this.parts.changed();
  }

  private weigh(rooms: RoomId[], reading: ArrivalReading): void {
    if (this.weighing) return;
    this.weighing = true;
    const walk = this.walk;
    this.parts
      .weigh(rooms, reading)
      .then((weighed) => {
        this.weighing = false;
        // A walk that began while this was out asks for its own rooms now.
        if (walk !== this.walk) {
          this.answered();
          return;
        }
        if (typeof weighed === 'string') {
          this.unweighable = walk;
          this.parts.record(`no time to the destination: ${weighed}`);
          return;
        }
        for (const room of weighed) this.rooms.set(room.room, room);
        this.readFights();
        this.answered();
      })
      .catch((error: unknown) => {
        this.weighing = false;
        this.unweighable = walk;
        this.parts.record(`weighing ${rooms.length} rooms failed: ${errorMessage(error)}`);
      });
  }

  /** The record's times for every monster on the way, then the estimate made again. */
  private readFights(): void {
    const names = new Set<string>();
    for (const room of this.rooms.values()) {
      for (const monster of room.monsters) names.add(monster.name);
    }
    if (names.size === 0) return;
    const walk = this.walk;
    const asked = ++this.fightsAsked;
    this.parts
      .fightMs([...names])
      .then((times) => {
        if (walk !== this.walk || asked !== this.fightsAsked) return;
        this.fightMs = times;
        this.key = '';
        this.answered();
      })
      .catch((error: unknown) => {
        this.parts.record(`reading the fight record failed: ${errorMessage(error)}`);
      });
  }

  /** The walk is not walking: nothing to count down, and the next walk starts afresh. */
  private end(): void {
    if (this.latest === null && this.estimate === null) return;
    this.walk += 1;
    this.latest = null;
    this.key = '';
    this.estimate = null;
    this.rooms.clear();
    this.fightMs = new Map();
    this.pace.reset();
  }

  private now(): number {
    return this.parts.now?.() ?? Date.now();
  }
}
