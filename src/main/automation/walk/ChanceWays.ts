/**
 * A room command that lands only some of the time (format 73): `dig grave`
 * puts the character in Musty Grottos on 7% of digs, the carriage at its
 * town on 85%. A try that moves nobody prints the realm's answer and a
 * prompt, so the step's deadline arrives with the character where it began,
 * and the command is said again. Where another way exists the tries stop at
 * `movement.chanceTries` times the expected count and the walk plans round
 * it; where it is the only way they never stop (the user, 2026-10-24).
 *
 * A try can take the item the way wants (the shovel breaks on 2%): after
 * each try that could have, the pack is listed, and a way whose item is gone
 * is fetched again before it is tried again. A ship's passage lands after
 * its spells run out, and the rooms it is waited in are the walk working.
 * The why is `mudengine-automation` › `parts/walking.md`.
 */
import type { CharacterState } from '../../../shared/character';
import { gatesWords } from '../../../shared/gateWords';
import { REFRESH } from '../../../shared/staleness';
import type { WalkHold } from '../../../shared/walk';
import { roomAddress, type RoomId, type Route, type RouteStep } from '../../../shared/world';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { CommandQueue } from '../CommandQueue';
import type { WalkClock } from './clock';
import type { WalkerEvents, WalkInFlight } from './ports';

export type ChanceWaysEvents = Pick<WalkerEvents, 'notice' | 'replan' | 'stateNow' | 'fetchAgain'>;

export interface ChanceWaysWalk extends Pick<
  WalkInFlight,
  'walking' | 'quiet' | 'publish' | 'stepWhenFree' | 'kind' | 'destination' | 'detour'
> {
  /** The journey planned again from `here` (`Walker.onward`). */
  onward(state: CharacterState, here: RoomId): void;
  /** How many tries a chance way gets before a way round is taken (`movement.chanceTries`). */
  chanceTries(): number;
}

/** Whether a step lands only on some tries: a chance landing or a draw. */
export function byChance(step: RouteStep): boolean {
  return (step.requirement?.tries ?? 1) > 1;
}

/** The items a step's gates want carried, which a try that breaks one leaves the way without. */
function carried(step: RouteStep): number[] {
  return (step.requirement?.gates ?? []).flatMap((gate) =>
    gate.kind === 'carry' ? [gate.item] : []
  );
}

/** Whether a try at this step can take the item it wants carried: the shovel's 2%. */
function canBreak(step: RouteStep): boolean {
  return (step.requirement?.breaks?.length ?? 0) > 0 && carried(step).length > 0;
}

/** A listing asked after a try that may have taken an item: when, and how many holds it was waited. */
interface PackListing {
  step: RouteStep;
  askedAt: number;
  waits: number;
}

/** Whether the pack was listed since the listing was asked. */
function listedSince(listing: PackListing, state: CharacterState): boolean {
  const listedAt = state.inventory.listedAt;
  return listedAt !== null && listedAt >= listing.askedAt;
}

/** The two waits a walk stands in with nothing sent, as `WalkProgress.hold` names them. */
export type WaitHold = Extract<WalkHold, 'passage' | 'roomSpell'>;

/** One way's key, so a replan of the same way keeps its count. */
const wayKey = (step: RouteStep): string => `${step.from}|${step.command ?? ''}`;

export class ChanceWays {
  /** The tries said at one way, keyed by its room and command so a replan keeps the count. */
  private tries: { key: string; count: number } | null = null;
  /** The way found to be the only way there, so it is not asked again. */
  private onlyWay: string | null = null;
  /** A listing asked after a try that may have taken an item, and when. */
  private listing: PackListing | null = null;
  /** A try that can break the item, sent and not yet followed by a listing. */
  private unlisted: { key: string; at: number } | null = null;
  /** The wait in hand: its way, which of the two it is, and when its beat runs out. */
  private waited: { key: string; hold: WaitHold; until: number } | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly events: ChanceWaysEvents,
    private readonly walk: ChanceWaysWalk,
    private readonly clock: Pick<WalkClock, 'afterHold' | 'clear'>
  ) {}

  /**
   * The step's deadline with the character still where it began: a try that
   * moved nobody. True where this answered it.
   */
  stayed(step: RouteStep, state: CharacterState): boolean {
    if (!byChance(step) || roomAddress(state.room) !== step.from) return false;
    this.clock.clear();
    const key = wayKey(step);
    const count = this.tries?.key === key ? this.tries.count + 1 : 1;
    this.tries = { key, count };
    const limit = Math.ceil(this.walk.chanceTries() * (step.requirement?.tries ?? 1));
    const round = count >= limit ? this.wayRound(step, key) : null;
    if (round !== null) {
      this.tries = null;
      if (!this.walk.quiet()) {
        this.events.notice?.(t('automation.walk.chanceGaveUp', { command: step.command, count }));
      }
      // The way round itself: a plan drawn again would take the cheaper chance way.
      this.walk.detour(round, state);
      return true;
    }
    if (canBreak(step)) {
      this.askPack(step);
      return true;
    }
    this.again(count === 1 ? step : null);
    return true;
  }

  /**
   * Ahead of a try, where the last one could have broken the item: the pack
   * listed first, or the listing already asked read now. The step's deadline
   * lists it (`stayed`), but a try answered another way never reaches it: a
   * monster walking in, the fight, then the step sent again on `*Combat Off*`,
   * which also cleared the timer that would have read the listing (orohost,
   * 2026-11-02: the shovel broke, the listing lacked it, and the next dig
   * was answered `Nothing happens.`). True where the try does not go now.
   */
  beforeTry(step: RouteStep, state: CharacterState): boolean {
    if (!byChance(step) || !canBreak(step)) return false;
    const listing = this.listing;
    if (listing !== null) {
      if (this.stillWaiting(listing, state)) {
        this.whenListed();
        return true;
      }
      if (this.judge(listing, state)) return true;
    }
    const key = wayKey(step);
    const listedAt = state.inventory.listedAt;
    const owed = this.unlisted;
    if (owed?.key === key && (listedAt === null || listedAt < owed.at)) {
      this.askPack(step);
      return true;
    }
    this.unlisted = { key, at: Date.now() };
    return false;
  }

  /**
   * Where a ship's passage is waited out: the room the board put the
   * character in, a beat at a time until the spells land it; and a room whose
   * own spell is the way, where it stands. True where `here` is one.
   */
  waitsOut(step: RouteStep, here: RoomId): boolean {
    const waits = step.requirement?.waits;
    if (waits === undefined || !waits.in.includes(here)) {
      this.waited = null;
      return false;
    }
    this.clock.clear();
    const roomSpell = step.requirement?.kind === 'room-spell';
    if (roomSpell && this.waitedEnough(step)) return true;
    // The spells' own ticks, and as long again, before the walk plans from here.
    const ms = waits.ticks * tuning().walk.passageTickMs * 2;
    /*
     * Said once a wait, not once a beat: every statline aboard asks again, and
     * the notice was printed for each (the user, 2026-12-06: about twenty in a
     * minute at Kingsport). The hold carries it from there.
     */
    const said = this.waitingOut(step) !== null;
    this.waited = {
      key: wayKey(step),
      hold: roomSpell ? 'roomSpell' : 'passage',
      until: Date.now() + ms + tuning().walk.holdMs
    };
    if (!said) {
      if (!this.walk.quiet()) {
        this.events.notice?.(
          roomSpell
            ? t('automation.walk.roomSpellWaiting', { room: step.name, ticks: waits.ticks })
            : t('automation.walk.passageWaiting', { command: step.command })
        );
      }
      this.walk.publish();
    }
    this.clock.afterHold(ms, () => {
      const state = this.events.stateNow?.();
      const at = state === undefined ? null : roomAddress(state.room);
      if (state !== undefined && at !== null && this.walk.walking()) this.walk.onward(state, at);
    });
    return true;
  }

  /**
   * Which wait the step in flight stands in, or null: what `WalkProgress.hold`
   * says while no other hold has the walk. It ends with the step, or with the
   * beat where nothing asked again. A wait whose step is no longer the one in
   * flight is forgotten here, so the same passage on the next lap is said
   * again: the walk publishes at every step, and a lap is shorter than a
   * passage's beat (ten minutes for the Swiftwind's 100 ticks).
   */
  waitingOut(step: RouteStep | undefined): WaitHold | null {
    const waited = this.waited;
    if (waited === null) return null;
    if (step === undefined || waited.key !== wayKey(step)) {
      this.waited = null;
      return null;
    }
    return Date.now() < waited.until ? waited.hold : null;
  }

  /**
   * A room's spell waited for as a chance way is tried: past `chanceTries`
   * waits, each twice the ticks expected, the way round where there is one.
   * True where the walk took it; an only way is waited for until it lands.
   */
  private waitedEnough(step: RouteStep): boolean {
    const key = `${step.from}|${step.to}`;
    const count = this.tries?.key === key ? this.tries.count + 1 : 1;
    this.tries = { key, count };
    const state = this.events.stateNow?.();
    if (count <= this.walk.chanceTries() || state === undefined) return false;
    const round = this.wayRound(step, key);
    if (round === null) return false;
    this.tries = null;
    if (!this.walk.quiet()) {
      this.events.notice?.(t('automation.walk.roomSpellGaveUp', { room: step.name, count }));
    }
    this.walk.detour(round, state);
    return true;
  }

  /**
   * The way to the journey's end from here without this step's way, or null
   * where it is the only way: asked once per way, since an only way is tried
   * until it lands and the answer does not change while it is.
   */
  private wayRound(step: RouteStep, key: string): Route | null {
    if (this.onlyWay === key) return null;
    const to = this.walk.destination()?.to;
    if (to === undefined || this.events.replan === undefined) return null;
    const round = this.events.replan(to, this.walk.kind(), {
      from: step.from,
      direction: step.direction
    });
    if (typeof round !== 'string' && !round.blocked && round.steps.length > 0) return round;
    this.onlyWay = key;
    return null;
  }

  /** The command said again after a beat; `first` is said once, at the first try that did not land. */
  private again(first: RouteStep | null = null): void {
    if (first !== null && !this.walk.quiet()) {
      const expected = Math.round(first.requirement?.tries ?? 1);
      this.events.notice?.(t('automation.walk.chanceTry', { command: first.command, expected }));
    }
    this.clock.afterHold(tuning().walk.holdMs, () => {
      if (this.walk.walking()) this.walk.stepWhenFree();
    });
  }

  /** The pack listed before the next try, since this one may have taken what the way wants. */
  private askPack(step: RouteStep): void {
    const askedAt = Date.now();
    // This listing answers the try owed one, whatever it finds.
    this.unlisted = null;
    this.listing = { step, askedAt, waits: 0 };
    this.queue.enqueue({
      ...REFRESH.pack,
      priority: 'probe',
      decision: 'walk-chance-try',
      expiresAt: askedAt + tuning().queue.unreadRetryMs,
      reason: t('automation.walk.reasonChancePack')
    });
    this.whenListed();
  }

  private whenListed(): void {
    const listing = this.listing;
    this.clock.afterHold(tuning().walk.holdMs, () => {
      const state = this.events.stateNow?.();
      // Read already (`beforeTry`), or a later listing asked: this timer has nothing to answer.
      if (listing === null || this.listing !== listing) return;
      if (state === undefined || !this.walk.walking()) return;
      if (this.stillWaiting(listing, state)) {
        listing.waits += 1;
        this.whenListed();
        return;
      }
      if (!this.judge(listing, state)) this.again();
    });
  }

  /** Whether the listing asked has not come yet and is still worth waiting for. */
  private stillWaiting(listing: PackListing, state: CharacterState): boolean {
    return (
      !listedSince(listing, state) &&
      listing.waits * tuning().walk.holdMs < tuning().queue.unreadRetryMs
    );
  }

  /**
   * The listing read: true where it lacks what the way wants and that is
   * being fetched, false where the way is tried again (the item is there, or
   * no listing came to say otherwise).
   */
  private judge(listing: PackListing, state: CharacterState): boolean {
    this.listing = null;
    const gone = carried(listing.step).filter((item) => !state.inventory.rows.includes(item));
    if (!listedSince(listing, state) || gone.length === 0) return false;
    this.fetch(listing.step, gone, state);
    return true;
  }

  /** What the try took, fetched again, and the journey walked on from there. */
  private fetch(step: RouteStep, gone: readonly number[], state: CharacterState): void {
    const to = this.walk.destination()?.to;
    const missing = gatesWords(
      (step.requirement?.gates ?? []).filter(
        (gate) => gate.kind === 'carry' && gone.includes(gate.item)
      ),
      t
    );
    if (!this.walk.quiet()) {
      this.events.notice?.(t('automation.walk.chanceItemGone', { command: step.command, missing }));
    }
    this.tries = null;
    if (to !== undefined && this.events.fetchAgain?.(gone, to, this.walk.kind()) === true) return;
    this.walk.onward(state, step.from);
  }
}
