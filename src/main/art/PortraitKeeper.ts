/**
 * One character's portrait (todo 20261019-0931-01): asked for once, the first
 * time its facts are complete, and after that only when they change, never
 * on a clock and never because the panel opened. The last one is kept on disk
 * and shown from there on the next launch before anything is read. One ask is
 * in flight at a time; facts that changed meanwhile are asked for after it.
 * A new drawing is asked for at most once an hour; facts that change inside
 * the hour are held, and the newest is asked for when it ends. Facts already
 * on disk are shown at once. A portrait shown is handed on to become a living
 * one (`LivingKeeper`, todo 20261209-1200-01): its film still takes the
 * picture's place and its idle loop plays over it, and its attack and cast
 * clips play once over the loop at the character's own swing or cast (todo
 * 20261212-0111-01).
 */
import type { CharacterState } from '../../shared/character';
import {
  NO_PORTRAIT,
  type ActionClip,
  type PortraitAsker,
  type PortraitChange,
  type PortraitFacts,
  type PortraitSource,
  type PortraitStatus,
  type PortraitView
} from '../../shared/portrait';
import { clockOf, errorMessage } from '../../shared/values';
import { InFlight } from '../app/inFlight';
import { AskLedger } from './AskLedger';
import type { StandIn } from './filmFacts';
import type { LivingPortrait, LivingShown } from './LivingKeeper';
import {
  dataUrlOf,
  NO_PORTRAIT_RECORD,
  type LastPortrait,
  type Picture,
  type PictureCache,
  type PortraitRecord
} from './pictureCache';
import { askerOf, factsHash, portraitFactsOf } from './portraitFacts';

export interface PortraitKeeperDeps {
  source: PortraitSource;
  cache: PictureCache;
  last: LastPortrait;
  /** `art.enabled`, read through. */
  enabled(): boolean;
  /** `tuning().art.newPortraitEveryMs`, read through. */
  everyMs(): number;
  now?: () => number;
  /** The view changed: to the windows, the picture only when it is new. */
  publish(change: PortraitChange): void;
  /** A refusal or a failure, said once for each set of facts. */
  say(message: string): void;
  /** A line in the session's activity log: an ask sent, held or let go. */
  record(text: string): void;
  /**
   * The kept film and loop to show for these facts in place of the drawn portrait while their
   * own are made (todo 20261210-2329-01), else null.
   */
  standIn(facts: PortraitFacts, hash: string): Promise<StandIn | null>;
  /** The living portrait shown portraits become, showing its stages here. */
  living(shown: LivingShown, track: (work: Promise<void>) => void): LivingPortrait;
}

export class PortraitKeeper {
  private view: PortraitView = NO_PORTRAIT;
  /** The bytes behind `view.picture`, for a save. */
  private shown: Picture | null = null;
  /** The facts each ask was for, and which the server did not answer. */
  private readonly ledger = new AskLedger();
  private inFlight = false;
  private latest: CharacterState | null = null;
  /** The parts of the state the facts are made of, as last seen, so a line that moved none of them costs nothing. */
  private seen: readonly unknown[] = [];
  private disposed = false;
  /** The character's own swings and casts told, to number each `action`. */
  private acts = 0;
  /** The last portrait shown and when this character last had one drawn, as kept on disk. */
  private record: PortraitRecord = NO_PORTRAIT_RECORD;
  /** The record has been read: until then whether the hour has passed is unknown. */
  private loaded = false;
  /** The ask held to the end of the hour, and the facts it was for. */
  private held: { timer: ReturnType<typeof setTimeout>; hash: string } | null = null;
  /** The read at start and the draw in flight, so a caller can wait for the disk to go quiet. */
  private readonly working = new InFlight();

  private readonly now: () => number;
  private readonly living: LivingPortrait;

  constructor(private readonly deps: PortraitKeeperDeps) {
    this.now = deps.now ?? Date.now;
    this.living = deps.living(
      {
        // The film still changes the picture, never why it is the one shown. A loop plays on
        // only over the picture it was made from.
        film: (picture) => {
          const same = dataUrlOf(picture) === this.view.picture;
          this.show(picture, false, same ? this.view : NOT_LIVING);
        },
        loop: (loop) => this.set({ ...this.view, loop: dataUrlOf(loop) }),
        clip: (kind, clip) => this.set({ ...this.view, [kind]: dataUrlOf(clip) })
      },
      (work) => void this.working.track(work)
    );
    void this.working.track(this.showLast());
  }

  current(): PortraitView {
    return this.view;
  }

  /** The picture shown, as drawn, or null before one. */
  picture(): Picture | null {
    return this.shown;
  }

  observe(state: CharacterState): void {
    const entered = this.ledger.entered(state.phase);
    const parts = [
      entered,
      this.deps.enabled(),
      state.race,
      state.className,
      state.appearance,
      state.progress,
      state.inventory.items,
      state.inventory.listedAt,
      // Not facts, but sent beside them: a name or realm read late still goes with the next ask.
      state.name,
      state.realm
    ];
    if (parts.length === this.seen.length && parts.every((part, at) => part === this.seen[at])) {
      return;
    }
    this.seen = parts;
    this.latest = state;
    this.consider();
  }

  /** The character's own swing or cast: its clip plays once, when there is one. */
  acted(kind: ActionClip): void {
    if (this.disposed || this.view[kind] === null) return;
    this.set({ ...this.view, action: { kind, n: ++this.acts } });
  }

  dispose(): void {
    this.disposed = true;
    this.release();
    this.living.stop();
  }

  /** Resolves once no read, draw or write is in flight, including one a finished draw started. */
  settled(): Promise<void> {
    return this.working.settled();
  }

  private consider(): void {
    const state = this.latest;
    if (state === null || !this.loaded || this.inFlight || this.disposed) return;
    if (!this.deps.enabled()) {
      // Turned back on, the same facts may be asked again.
      this.ledger.clear();
      this.release();
      this.living.stop();
      this.status({ kind: 'off' });
      return;
    }
    const facts = portraitFactsOf(state);
    if (facts === null) {
      this.status({ kind: 'incomplete' });
      return;
    }
    const hash = factsHash(facts);
    // Already held: asking again only finds the hour still running, and the draw's own
    // `finally` lands here, so without this it went round for good (yang, 2026-11-29:
    // 671,041 held lines filled the activity log in four minutes).
    if (hash === this.held?.hash) return;
    if (this.ledger.has(hash)) {
      if (this.held === null) return;
      // Back to facts asked for before while newer ones were held: the held ones are not wanted,
      // and these are shown again, from the disk when they are on it.
      this.release();
      this.ledger.forget(hash);
    }
    this.ledger.begin(hash);
    this.inFlight = true;
    void this.working.track(
      this.draw(hash, facts, () => this.pictureFor(facts, hash)).finally(() => {
        this.inFlight = false;
        this.consider();
      })
    );
  }

  /** The kept picture for these facts, else the server's. */
  private async pictureFor(facts: PortraitFacts, hash: string): Promise<Picture | PortraitStatus> {
    const kept = await this.deps.cache.get(hash);
    if (kept !== null) return kept;
    const now = this.now();
    const { askedAt } = this.record;
    if (askedAt !== null && now - askedAt < this.deps.everyMs()) {
      return { kind: 'held', until: askedAt + this.deps.everyMs() };
    }
    this.deps.record(`new portrait ${hash} asked for`);
    this.status({ kind: 'waiting' });
    const result = await this.deps.source.portraitOf(facts, () => this.disposed, this.asker());
    // Only an answer starts the hour: a server that was not reached drew nothing.
    if (result.kind === 'picture' || result.kind === 'refused') {
      this.record = { ...this.record, askedAt: now };
    }
    if (result.kind === 'picture') {
      const picture = { bytes: result.bytes, type: result.type };
      await this.deps.cache.put(hash, picture);
      return picture;
    }
    if (result.kind === 'refused') await this.deps.last.write(this.record);
    if (result.kind !== 'unavailable') this.deps.say(result.reason);
    return result;
  }

  private async draw(
    hash: string,
    facts: PortraitFacts,
    get: () => Promise<Picture | PortraitStatus>
  ): Promise<void> {
    try {
      const got = await get();
      if (this.disposed) return;
      if ('bytes' in got) {
        // The closest living portrait kept stays up rather than the drawn one while this one's
        // film still and loop are made (todo 20261210-2329-01).
        const standIn = await this.deps.standIn(facts, hash);
        if (this.disposed) return;
        if (standIn === null) this.show(got);
        else {
          const { film, loop, clips } = standIn;
          this.show(film, true, {
            loop: loop === null ? null : dataUrlOf(loop),
            attack: clips.attack === null ? null : dataUrlOf(clips.attack),
            cast: clips.cast === null ? null : dataUrlOf(clips.cast)
          });
          // A save is of this character's portrait, not of the one standing in for it.
          this.shown = got;
        }
        // Another portrait's film still or loop still under way is let go here, not when new
        // facts are first seen: those may be held for the hour while this portrait stays shown.
        this.living.develop(facts, hash, this.asker(), standIn?.loop != null);
        this.record = { ...this.record, hash };
        await this.deps.last.write(this.record);
      } else {
        if (got.kind === 'unreachable') this.ledger.failed(hash);
        if (got.kind === 'held') this.hold(hash, got.until, 'one an hour');
        if (got.kind === 'limited') this.hold(hash, got.until, got.reason);
        this.status(got);
      }
    } catch (error) {
      // The disk, not the server: said, and asked again on the next entry.
      const reason = errorMessage(error);
      this.deps.say(reason);
      this.ledger.failed(hash);
      this.status({ kind: 'unreachable', reason });
    }
  }

  /** Whose portrait this is, from the newest state, for the art server's gallery. */
  private asker(): PortraitAsker | null {
    return this.latest === null ? null : askerOf(this.latest);
  }

  /**
   * These facts were not drawn: asked for, or the newest since, when the hour ends or the
   * server's limit is over.
   */
  private hold(hash: string, until: number, why: string): void {
    this.ledger.forget(hash);
    this.release();
    this.deps.record(`new portrait ${hash} held until ${clockOf(until)}: ${why}`);
    const timer = setTimeout(
      () => {
        this.held = null;
        this.deps.record(`the portrait hold is over (${why})`);
        this.consider();
      },
      Math.max(0, until - this.now())
    );
    this.held = { timer, hash };
  }

  private release(): void {
    if (this.held !== null) clearTimeout(this.held.timer);
    this.held = null;
  }

  private async showLast(): Promise<void> {
    try {
      this.record = await this.deps.last.read();
      const { hash } = this.record;
      const kept = hash === null ? null : await this.deps.cache.get(hash);
      if (kept !== null && !this.disposed) this.show(kept, false);
    } catch (error) {
      this.deps.say(errorMessage(error));
    } finally {
      this.loaded = true;
      this.consider();
    }
  }

  /** A picture in the portrait's place; a new portrait's loop and clips are not made yet. */
  private show(picture: Picture, drawn = true, living: Living = NOT_LIVING): void {
    this.shown = picture;
    const status: PortraitStatus = drawn ? { kind: 'drawn' } : this.view.status;
    const { loop, attack, cast } = living;
    this.set({ ...this.view, picture: dataUrlOf(picture), loop, attack, cast, status });
  }

  private status(status: PortraitStatus): void {
    this.set({ ...this.view, status });
  }

  private set(view: PortraitView): void {
    const changed = SENT_ONCE.filter((part) => view[part] !== this.view[part]);
    if (changed.length === 0 && sameStatus(view.status, this.view.status)) return;
    this.view = view;
    // A status alone is a few bytes; a picture is most of a megabyte and a loop or a clip more,
    // each sent once.
    this.deps.publish({
      status: view.status,
      ...Object.fromEntries(changed.map((part) => [part, view[part]]))
    });
  }
}

/** What plays over a picture, each a `data:` URL or null. */
type Living = Pick<PortraitView, 'loop' | 'attack' | 'cast'>;

const NOT_LIVING: Living = { loop: null, attack: null, cast: null };

/** The parts of the view sent only when each changes; the status goes every time. */
const SENT_ONCE = ['picture', 'loop', 'attack', 'cast', 'action'] as const;

function sameStatus(a: PortraitStatus, b: PortraitStatus): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
