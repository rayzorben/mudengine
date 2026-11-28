/**
 * The queue behind each row's gear tag on the Hunting card. One spot is
 * worked on at a time, because main runs only the newest gear search and the
 * newest scoring and answers the one before each null. The rows on screen are
 * the whole queue, so it is no longer than the card's list; the selected spot
 * goes to the front with a full search. `reset` drops everything when the
 * rated character or what it wears changes.
 */
import type { HuntGear } from '@shared/huntCharacter';
import type { HuntScored, HuntSpot } from '@shared/huntPlan';
import { errorMessage } from '@shared/values';
import { findNeeds, NeedsDropped, type HuntNeeds } from './huntNeeds';

/** What is known of one spot's gear: what was found, how hard it was looked for, and whether it is being. */
export interface GearCheck {
  /** Null until a search has answered. */
  readonly needs: HuntNeeds | null;
  /** The answer came from a full search, which the selected spot gets. */
  readonly full: boolean;
  readonly checking: boolean;
  readonly failed: boolean;
}

export interface GearJob {
  readonly key: string;
  readonly spot: HuntSpot;
  /** The lairs whose best gear is searched for. */
  readonly seeds: readonly string[];
}

export interface GearAsks {
  search(lair: string, gear: HuntGear, quick: boolean): Promise<HuntGear | null>;
  score(spot: HuntSpot, gears: readonly HuntGear[]): Promise<readonly HuntScored[] | null>;
}

interface Queued extends GearJob {
  readonly full: boolean;
}

export class GearChecks {
  private gen = 0;
  private worn: HuntGear = {};
  private queue: Queued[] = [];
  private running = false;
  private readonly known = new Map<string, GearCheck>();

  /**
   * @param asks Main's search and scoring for the rated character.
   * @param changed Called with every check known, each time one moves.
   */
  constructor(
    private readonly asks: GearAsks,
    private readonly changed: (checks: ReadonlyMap<string, GearCheck>) => void
  ) {}

  /** Forgets every check and drops the queue: the rated character, or the gear it is priced in, changed. */
  reset(worn: HuntGear): void {
    this.gen += 1;
    this.worn = worn;
    this.queue = [];
    this.running = false;
    this.known.clear();
    this.publish();
  }

  /** The rows on screen: each not yet checked is queued for a quick search, and nothing else stays queued. */
  want(jobs: readonly GearJob[]): void {
    const full = this.queue.filter((job) => job.full);
    const queued = new Set(this.queue.filter((job) => !job.full).map((job) => job.key));
    const quick = jobs.filter((job) => !this.known.has(job.key) || queued.has(job.key));
    const waiting = new Set(quick.map((job) => job.key));
    const left = [...queued].filter((key) => !waiting.has(key));
    this.queue = [...full, ...quick.map((job) => ({ ...job, full: false }))];
    // The same rows as before: nothing to say, so no listener is woken.
    if (left.length === 0 && quick.every((job) => queued.has(job.key))) return;
    // A row that left the screen before its turn is no longer being checked.
    for (const key of left) this.known.delete(key);
    for (const job of quick) this.mark(job.key, { checking: true });
    this.publish();
    this.pump();
  }

  /** The selected spot: a full search, ahead of every row's quick one. */
  open(job: GearJob): void {
    const had = this.known.get(job.key);
    if (had?.full === true && (had.needs !== null || had.checking)) return;
    this.queue = [{ ...job, full: true }, ...this.queue.filter((one) => one.key !== job.key)];
    this.mark(job.key, { checking: true, full: true, failed: false });
    this.publish();
    this.pump();
  }

  private mark(key: string, patch: Partial<GearCheck>): void {
    const had = this.known.get(key) ?? { needs: null, full: false, checking: false, failed: false };
    this.known.set(key, { ...had, ...patch });
  }

  private publish(): void {
    this.changed(new Map(this.known));
  }

  private pump(): void {
    if (this.running) return;
    this.running = true;
    void this.work(this.gen);
  }

  private async work(gen: number): Promise<void> {
    const stale = (): boolean => gen !== this.gen;
    for (;;) {
      const job = stale() ? undefined : this.queue.shift();
      if (job === undefined) break;
      try {
        const needs = await findNeeds(
          { ...this.asks, stale },
          job.spot,
          job.seeds,
          this.worn,
          !job.full
        );
        if (stale()) break;
        this.mark(job.key, { needs, full: job.full, checking: false, failed: false });
      } catch (error) {
        if (stale()) break;
        // An answer main dropped for another window's ask is a failure here: it is not asked again until a reset.
        if (!(error instanceof NeedsDropped)) {
          console.error(`[hunt] gear check for ${job.key}: ${errorMessage(error)}`);
        }
        this.mark(job.key, { checking: false, failed: true });
      }
      this.publish();
    }
    // A reset started a new generation, whose own pump owns the flag.
    if (!stale()) this.running = false;
  }
}
