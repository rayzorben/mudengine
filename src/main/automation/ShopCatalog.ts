/**
 * Listing every ganghouse shop (the palette's *List every ganghouse shop*,
 * the user's ask, 2026-11-28): each house's shop and its shop on Main Road,
 * walked in the navigation engine's order (`RoomRound`), `list` typed in each
 * and the counter's answer kept in the realm's shop record like any `list`
 * (`Records.recordListing`). The realm never restocks a ganghouse shop, so
 * that record is the only place their stock shows. A shop whose answer the
 * client could not read in `tuning.shopCatalog.answerMs` is said and passed:
 * an empty counter prints only its heading, which reads as no listing. A run
 * away, being attacked with auto-combat off, leaving the realm, a death, the
 * switch and the player's stop end it. See `mudengine-automation` ›
 * *Listing every ganghouse shop*.
 */
import type { CommandQueue } from './CommandQueue';
import type { SessionModule } from './Module';
import { RoomRound, type RoundLegs } from './RoomRound';
import {
  tripEndedBy,
  tripHeld,
  tripRefusal,
  type TripEnd,
  type TripGuards,
  type TripRefusal
} from './tripGuards';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { RoomRoundOrder } from '../../shared/roomRound';
import type { RoomId } from '../../shared/world';

export interface ShopCatalogPlanner extends RoundLegs, TripGuards {
  current(): CharacterState;
  /** Turns the master switch on for the walk, as the palette's *Go to* does; its refusal, or null. */
  switchedOnFor(start: () => string | null): string | null;
  /** The ganghouse shops from here, in walking order, or why there is no catalog. */
  plan(): RoomRoundOrder | string;
  /** The room's name, as the realm states it. */
  nameOf(room: RoomId): string;
}

export interface ShopCatalogEvents {
  notice?: NoticeSink;
  decided?(decision: SafetyDecision): void;
}

/** The `list` under way in one shop. */
interface Listing {
  room: RoomId;
  /** When `list` was written to the socket; null while it waits in the queue. */
  sentAt: number | null;
}

interface Run {
  round: RoomRound;
  listing: Listing | null;
  listed: number;
  unread: number;
  missed: number;
  unreached: number;
}

const ACTION = 'list every ganghouse shop';
const DECISION = 'shop-catalog';
const LIST_KEY = 'shop-catalog-list';

export class ShopCatalog implements SessionModule {
  private run: Run | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private enabled: boolean,
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly planner: ShopCatalogPlanner,
    private readonly events: ShopCatalogEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.finish(t('automation.shopCatalog.endedSwitchedOff'), false);
  }

  reset(): void {
    this.clear();
    this.run = null;
  }

  dispose(): void {
    this.clear();
  }

  get busy(): boolean {
    return this.run !== null;
  }

  /** Starts the catalog; its refusal, said and traced, or null once under way. */
  start(state: CharacterState): string | null {
    const why = tripRefusal(this.planner, state, this.run !== null);
    if (why !== null) return this.refuse(this.refusalWords(why));
    const plan = this.planner.plan();
    if (typeof plan === 'string') return this.refuse(plan);
    // A walk the player sends the character on turns the master switch on.
    const refused = this.planner.switchedOnFor(() => this.begin(plan));
    return refused === null ? null : this.refuse(refused);
  }

  /** The player's stop, through `Travel.stopMoving`, a death or a walk back for a member. */
  stop(why: string): void {
    this.finish(t('automation.shopCatalog.endedStopped', { why }), false);
  }

  /** What every other trip is told when the character is needed elsewhere (`HostTrips.endTrips`). */
  abandon(why: string): void {
    this.stop(why);
  }

  onCharacter(state: CharacterState): void {
    const run = this.run;
    if (run === null) return;
    const ended = tripEndedBy(this.planner, state);
    if (ended !== null) {
      this.finish(this.endWords(ended), false);
      return;
    }
    const listing = run.listing;
    if (listing !== null) {
      this.answered(run, listing, state);
      return;
    }
    if (!run.round.between || tripHeld(this.planner, state)) return;
    run.round.between = false;
    this.next(run);
  }

  onWalkEnded(arrived: boolean, reason: string | null): void {
    const run = this.run;
    if (run === null || !run.round.walking) return;
    const ended = run.round.walkEnded(arrived, reason);
    if (ended?.kind === 'here') {
      this.list(run, ended.room);
      return;
    }
    if (ended?.kind === 'missed') this.missed(run, ended.room, ended.why);
    if (this.run === run) run.round.between = true;
  }

  private begin(plan: RoomRoundOrder): string | null {
    if (!this.enabled) return t('automation.shopCatalog.refusalSwitchedOff');
    const run: Run = {
      round: new RoomRound(plan.rooms, this.planner),
      listing: null,
      listed: 0,
      unread: 0,
      missed: 0,
      unreached: plan.unreached.length
    };
    this.run = run;
    this.events.notice?.(
      t('automation.shopCatalog.starting', { shops: plan.rooms.length, steps: plan.steps }),
      DECISION
    );
    if (plan.unreached.length > 0) {
      const names = plan.unreached.map((room) => this.planner.nameOf(room)).join(', ');
      this.events.notice?.(t('automation.shopCatalog.unreached', { shops: names }), DECISION);
    }
    this.next(run);
    return null;
  }

  /** The walk to the next shop not yet listed, stopping first at one it passes. */
  private next(run: Run): void {
    // Each pass marks a room done, starts a walk or a listing, so this ends.
    while (this.run === run) {
      const step = run.round.step();
      switch (step.kind) {
        case 'over':
          this.finish(
            t('automation.shopCatalog.done', {
              listed: run.listed,
              unread: run.unread,
              missed: run.missed + run.unreached
            }),
            run.listed > 0
          );
          return;
        case 'here':
          this.list(run, step.room);
          return;
        case 'missed':
          this.missed(run, step.room, step.why);
          continue;
        case 'walking':
          return;
        default: {
          const never: never = step;
          return never;
        }
      }
    }
  }

  /** `list` in the shop stood in, timed from the send. */
  private list(run: Run, room: RoomId): void {
    const listing: Listing = { room, sentAt: null };
    run.listing = listing;
    const { sendMs, answerMs } = tuning().shopCatalog;
    const queued = this.queue.enqueue({
      command: 'list',
      priority: 'probe',
      coalesceKey: LIST_KEY,
      expiresAt: this.now() + sendMs,
      reason: t('automation.shopCatalog.reasonList', { shop: this.planner.nameOf(room) }),
      // The counter answers only in its own room, and not while a fight holds the character
      // there; a catalog stopped since takes back its `list`.
      stillWanted: () =>
        this.listingNow(run, listing) && this.planner.here() === room && !this.planner.fighting(),
      onSent: () => {
        if (!this.listingNow(run, listing)) return;
        listing.sentAt = this.now();
        this.arm(answerMs, () => this.unanswered(run, listing));
      }
    });
    if (!queued) {
      this.passOn(run, listing, t('automation.shopCatalog.whyNotQueued'));
      return;
    }
    // The queue may hold it, or drop it unsent; this deadline covers both. One sent at once has its own.
    if (listing.sentAt === null) this.arm(sendMs + answerMs, () => this.unanswered(run, listing));
  }

  /** The counter's listing for this room, read after the `list` went: the shop is listed. */
  private answered(run: Run, listing: Listing, state: CharacterState): void {
    const shop = state.shopListing;
    if (listing.sentAt === null || shop === null || shop.at < listing.sentAt) return;
    if (this.planner.here() !== listing.room) return;
    this.clear();
    run.listing = null;
    run.listed += 1;
    run.round.visited(listing.room);
    this.events.notice?.(
      t('automation.shopCatalog.listed', {
        shop: this.planner.nameOf(listing.room),
        items: shop.items.length,
        done: run.round.done.size,
        shops: run.round.rooms.length
      }),
      DECISION
    );
    this.onward(run);
  }

  /** No listing came back in time: an empty counter, or a `list` that never went. */
  private unanswered(run: Run, listing: Listing): void {
    this.timer = null;
    if (this.run !== run || run.listing !== listing) return;
    if (listing.sentAt === null) {
      this.passOn(run, listing, t('automation.shopCatalog.whyNotSent'));
      return;
    }
    run.listing = null;
    run.unread += 1;
    run.round.visited(listing.room);
    this.events.notice?.(
      t('automation.shopCatalog.unread', { shop: this.planner.nameOf(listing.room) }),
      DECISION
    );
    this.onward(run);
  }

  private passOn(run: Run, listing: Listing, why: string): void {
    this.clear();
    run.listing = null;
    this.missed(run, listing.room, why);
    this.onward(run);
  }

  /** On to the next shop now, or on the next line once nothing holds the character. */
  private onward(run: Run): void {
    if (this.run !== run) return;
    if (tripHeld(this.planner, this.planner.current())) run.round.between = true;
    else this.next(run);
  }

  private missed(run: Run, room: RoomId, why: string | null): void {
    run.round.passedOver(room);
    run.missed += 1;
    const shop = this.planner.nameOf(room);
    this.events.notice?.(
      why === null
        ? t('automation.shopCatalog.missedNoWay', { shop })
        : t('automation.shopCatalog.missed', { shop, why }),
      DECISION
    );
  }

  /** The catalog's words for what ended it (`tripEndedBy`). */
  private endWords(end: TripEnd): string {
    switch (end) {
      case 'left-realm':
        return t('automation.shopCatalog.endedLeftRealm');
      case 'ran-away':
        return t('automation.shopCatalog.endedRanAway');
      case 'attacked':
        return t('automation.shopCatalog.endedAttacked');
      default: {
        const never: never = end;
        return never;
      }
    }
  }

  /** The catalog's words for why it cannot start (`tripRefusal`). */
  private refusalWords(why: TripRefusal): string {
    switch (why) {
      case 'not-in-realm':
        return t('automation.shopCatalog.refusalNotInRealm');
      case 'running':
        return t('automation.shopCatalog.refusalRunning');
      case 'fighting':
        return t('automation.shopCatalog.refusalFighting');
      case 'looping':
        return t('automation.shopCatalog.refusalLooping');
      case 'busy':
        return t('automation.shopCatalog.refusalBusy');
      default: {
        const never: never = why;
        return never;
      }
    }
  }

  /** Whether this `list` is still the one the catalog under way waits on. */
  private listingNow(run: Run, listing: Listing): boolean {
    return this.run === run && run.listing === listing;
  }

  /** The catalog over: what came of it said and traced. */
  private finish(said: string, acted: boolean): void {
    const run = this.run;
    this.run = null;
    this.clear();
    if (run === null) return;
    run.listing = null;
    this.events.notice?.(said, DECISION);
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.shopCatalog.because'),
      acted
    });
  }

  private refuse(why: string): string {
    const sentence = t('automation.shopCatalog.refused', { why });
    this.events.notice?.(sentence, DECISION);
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.shopCatalog.because'),
      acted: false,
      refused: sentence
    });
    return why;
  }

  private arm(ms: number, fire: () => void): void {
    this.clear();
    this.timer = setTimeout(fire, ms);
    this.timer.unref?.();
  }

  private clear(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}
