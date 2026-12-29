/**
 * Walking a gear trip (`shared/gearTrip.ts`): each stop in the plan's order,
 * a vault drawn on (`Withdrawal`) or a counter bought from one item at a time
 * (`Handover`, the pack gaining it the confirmation) and its scrolls read
 * there (`ScrollReading`), then the bought items worn. Started only by the
 * player from the Gear card (or an extension), and walked or run as they
 * chose: a run turns auto-combat off for the way and on again however it
 * ends, as *Run it* does. Each leg is planned again from where the character stands, never
 * replayed; a fight on the way is waited out and the leg planned again, up to
 * `tuning.gear.maxLegs`. Yields to an escape; holds the lap; dropped on a
 * death; every ending said. See `mudengine-automation` › *Errands*.
 */
import { offerEach, type CommandQueue } from './CommandQueue';
import { runStarted } from './walk/startWords';
import { Handover, type HandoverEnd } from './Handover';
import type { SessionModule } from './Module';
import { tripRefusal, type TripPlanner } from './askedTrip';
import { walkLeg } from './errandLeg';
import { clashNotices } from './gearNotices';
import { stoppedByPerson } from './personStop';
import { ScrollReading, type ScrollReadingEnd } from './ScrollReading';
import { Withdrawal, type WithdrawalEnd } from './Withdrawal';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import { fightIsRunning, type CharacterState } from '../../shared/character';
import type { GearPlan } from '../../shared/gear';
import {
  planBuys,
  type GearBuy,
  type GearStop,
  type GearTripPlan,
  type GearTripProgress,
  type GearTripStage
} from '../../shared/gearTrip';
import type { RoomId, Route } from '../../shared/world';
import type { Pace } from '../../shared/walk';

export interface GearTripPlanner extends TripPlanner {
  here(): RoomId | null;
  /** The character as it stands. */
  current(): CharacterState;
  routeTo(room: RoomId): Route | string;
  /** Hands the leg to the walker, timed to the rounds where `run`; its refusal, or null. */
  walk(route: Route, run: boolean): string | null;
  /** Whether the leg is walked or run, as the combat switch stands (todo 129). */
  pace(): Pace;
  /** An escape in flight, which outranks the trip once it is under way. */
  escaping(): boolean;
  /** *Run it*'s switch: true where auto-combat went off for the way. */
  combatOffForRun(): boolean;
  /** The run's way is over, done or stopped short: auto-combat back on, said. */
  combatOnAfterRun(arrived: boolean): void;
  /** What puts the bought items on, the slot's weakest taken off first where it must be. */
  wearing(
    bought: readonly GearBuy[],
    state: CharacterState
  ): Pick<GearPlan, 'commands' | 'clashes'>;
  /** The bought items that are scrolls teaching a spell, by name. */
  scrolls(bought: readonly GearBuy[]): string[];
}

export interface GearTripEvents {
  notice?(message: string): void;
  decided?(decision: SafetyDecision): void;
  gearTrip?(progress: GearTripProgress | null): void;
}

interface Trip {
  plan: GearTripPlan;
  run: boolean;
  /** Whether the lap was running and is held for the trip. */
  held: boolean;
  /** Whether this trip turned auto-combat off, and so turns it on at the end. */
  combatOff: boolean;
  /** Whether a leg's start line has said so yet; the clause is said once a trip. */
  combatOffSaid: boolean;
  stop: number;
  stage: GearTripStage;
  /** Walking, or waiting out a fight before the leg is planned again. */
  waiting: boolean;
  legs: number;
  bought: string[];
  missed: string[];
}

const ACTION = 'gear trip';

export class GearTrip implements SessionModule {
  private trip: Trip | null = null;
  private readonly handover: Handover;
  private readonly withdrawal: Withdrawal;
  private readonly reading: ScrollReading;
  private last: GearTripProgress | null = null;

  constructor(
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly planner: GearTripPlanner,
    private readonly events: GearTripEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    this.handover = new Handover(
      queue,
      {
        here: planner.here,
        routeTo: planner.routeTo,
        walk: (route) => planner.walk(route, false),
        pace: planner.pace
      },
      { ended: (end) => this.bought(end) },
      now
    );
    this.withdrawal = new Withdrawal(queue, { ended: (end) => this.drew(end) }, now);
    this.reading = new ScrollReading(
      queue,
      {
        ended: (end) => this.read(end),
        again: (scroll) => this.trace(t('automation.gearTrip.readAgain', { item: scroll }))
      },
      now
    );
  }

  configure(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled && this.trip !== null) this.end(t('automation.hostTrip.endedSwitchedOff'));
  }

  reset(): void {
    this.handover.cancel();
    this.withdrawal.cancel();
    this.reading.cancel();
    this.trip = null;
  }

  get busy(): boolean {
    return this.trip !== null;
  }

  /** The trip under way, or the last one as it ended. */
  get progress(): GearTripProgress | null {
    return this.trip === null ? this.last : this.progressOf(this.trip, null);
  }

  /** A death, or a walk back for a member: the trip ends, saying `why`. */
  abandon(why: string): void {
    if (this.trip !== null) this.end(why);
  }

  /** The player's Stop. */
  stop(): void {
    if (this.trip !== null) this.end(t('automation.gearTrip.stoppedByPlayer'));
  }

  /** One trip; its refusal, said, or null once under way. */
  start(plan: GearTripPlan, run: boolean, state: CharacterState): string | null {
    const names = planBuys(plan).map((buy) => buy.name);
    const running = this.trip !== null;
    const refused =
      tripRefusal(names, { enabled: this.enabled, running }, state, this.planner) ??
      plan.refusal ??
      null;
    if (refused !== null) {
      this.say(t('automation.gearTrip.refused', { why: refused }), refused);
      return refused;
    }
    const combatOff = run && this.planner.combatOffForRun();
    const held = this.planner.looping();
    const trip: Trip = {
      plan,
      run,
      held,
      combatOff,
      combatOffSaid: false,
      stop: 0,
      stage: 'walking',
      waiting: false,
      legs: 0,
      bought: [],
      missed: []
    };
    this.trip = trip;
    if (held) this.planner.hold();
    this.events.notice?.(
      plan.stops.length === 1
        ? t('automation.gearTrip.going.one', { moves: plan.moves })
        : t('automation.gearTrip.going.many', { stops: plan.stops.length, moves: plan.moves })
    );
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.gearTrip.because'),
      acted: true
    });
    this.toStop(trip, state);
    return null;
  }

  onBlock(block: Block): void {
    this.withdrawal.onBlock(block);
    this.reading.onBlock(block);
  }

  onCharacter(state: CharacterState): void {
    const trip = this.trip;
    if (trip === null) return;
    this.handover.onCharacter(state);
    this.withdrawal.onCharacter(state);
    if (this.trip === trip && trip.waiting) {
      if (fightIsRunning(state) || this.planner.moveInFlight()) return;
      trip.waiting = false;
      this.leg(trip);
    }
  }

  onWalkEnded(arrived: boolean, reason: string | null, state: CharacterState): void {
    const trip = this.trip;
    if (trip === null || trip.stage !== 'walking' || trip.waiting) return;
    const stop = trip.plan.stops[trip.stop];
    if (stop === undefined) return;
    if (arrived && this.planner.here() === stop.room) {
      this.arrive(trip, stop, state);
      return;
    }
    // A fight stops the walker and is waited out; anything else ends the trip, said.
    if (!stoppedByPerson(reason) && fightIsRunning(state)) {
      trip.waiting = true;
      return;
    }
    this.end(t('automation.gearTrip.notReached', { place: stop.place, why: reason ?? '' }));
  }

  private toStop(trip: Trip, state: CharacterState): void {
    const stop = trip.plan.stops[trip.stop];
    if (stop === undefined) {
      this.wear(trip, state);
      return;
    }
    trip.stage = 'walking';
    trip.legs = 0;
    trip.waiting = false;
    if (this.planner.here() === stop.room) {
      this.arrive(trip, stop, state);
      return;
    }
    this.leg(trip);
  }

  /** Plan and walk the leg to the current stop from where the character stands. */
  private leg(trip: Trip): void {
    const stop = trip.plan.stops[trip.stop]!;
    trip.legs += 1;
    const walker = {
      ...this.planner,
      walk: (route: Route): string | null => {
        const refused = this.planner.walk(route, trip.run);
        // A run's one start line, for a walk that is going; the switch's clause once a trip.
        if (refused === null && trip.run && this.planner.walking()) {
          this.events.notice?.(runStarted(route, trip.combatOff && !trip.combatOffSaid));
          trip.combatOffSaid = trip.combatOffSaid || trip.combatOff;
        }
        return refused;
      }
    };
    const refused = walkLeg(
      walker,
      stop.room as RoomId,
      stop.place,
      trip.legs,
      tuning().gear.maxLegs
    );
    if (refused === null) {
      this.publish(trip);
      return;
    }
    this.end(
      'ends' in refused
        ? refused.ends
        : t('automation.gearTrip.notReached', { place: stop.place, why: refused.notReached })
    );
  }

  private arrive(trip: Trip, stop: GearStop, state: CharacterState): void {
    switch (stop.kind) {
      case 'bank': {
        trip.stage = 'bank';
        const { expiresMs } = tuning().supplies;
        const { vaultMs } = tuning().gear;
        this.withdrawal.start({
          vault: { shop: stop.shop, name: stop.bank },
          need: 1,
          wanted: stop.withdraw,
          key: 'gear',
          reasons: {
            balance: t('automation.supplies.reasonBalance', { bank: stop.bank }),
            withdraw: (amount) =>
              t('automation.gearTrip.reasonWithdraw', { amount: amount.toLocaleString() })
          },
          answerMs: vaultMs,
          expiresMs
        });
        break;
      }
      case 'shop':
        trip.stage = 'buying';
        this.handover.start(
          {
            at: null,
            verb: 'buy',
            items: stop.items.map((item) => item.name),
            key: 'gear',
            reason: (item) => t('automation.gearTrip.reasonBuy', { item, shop: stop.shop }),
            receives: true,
            confirmMs: tuning().gear.confirmMs
          },
          state
        );
        break;
      default: {
        const never: never = stop;
        return never;
      }
    }
    this.publish(trip);
  }

  /** What the vault did; the counters ahead are walked to either way, and refuse what the purse lacks. */
  private drew(end: WithdrawalEnd): void {
    const trip = this.trip;
    const stop = trip?.plan.stops[trip.stop];
    if (trip === null || stop?.kind !== 'bank') return;
    switch (end.kind) {
      case 'paid':
        this.events.notice?.(
          t('automation.gearTrip.withdrew', {
            amount: end.amount.toLocaleString(),
            bank: stop.bank
          })
        );
        break;
      case 'short':
        this.say(
          t('automation.gearTrip.bankShort', { bank: stop.bank, held: end.held.toLocaleString() }),
          stop.bank
        );
        break;
      case 'silent':
        this.say(t('automation.gearTrip.bankSilent', { bank: stop.bank }), stop.bank);
        break;
      default: {
        const never: never = end;
        return never;
      }
    }
    this.next(trip);
  }

  /** What the counter sold. Its scrolls are read here: a trip that ends on the way has learned them. */
  private bought(end: HandoverEnd): void {
    const trip = this.trip;
    if (trip === null || end.kind !== 'handed') return;
    trip.bought.push(...end.gone);
    const missed = [...end.unanswered, ...end.unsent];
    trip.missed.push(...missed);
    if (end.gone.length > 0) {
      this.events.notice?.(t('automation.gearTrip.bought', { items: end.gone.join(', ') }));
    }
    if (missed.length > 0) {
      this.say(t('automation.gearTrip.notSold', { items: missed.join(', ') }), missed.join(', '));
    }
    const stop = trip.plan.stops[trip.stop];
    const scrolls = stop?.kind === 'shop' ? this.planner.scrolls(soldOf(stop.items, end.gone)) : [];
    if (scrolls.length === 0) {
      this.next(trip);
      return;
    }
    trip.stage = 'reading';
    this.publish(trip);
    this.reading.start({
      scrolls,
      key: 'gear',
      reason: t('automation.gearTrip.reasonRead'),
      answerMs: tuning().gear.confirmMs,
      expiresMs: tuning().supplies.expiresMs,
      againMs: tuning().gear.readAgainMs,
      againTries: tuning().gear.readAgainTries
    });
  }

  /** What the scrolls taught; the trip goes on either way. */
  private read(end: ScrollReadingEnd): void {
    const trip = this.trip;
    if (trip === null) return;
    if (end.learned.length > 0) {
      this.events.notice?.(t('automation.gearTrip.read', { items: end.learned.join(', ') }));
    }
    if (end.kept.length > 0) {
      const kept = end.kept.join(', ');
      this.say(t('automation.gearTrip.notRead', { items: kept }), kept);
    }
    if (end.roundUsed.length > 0) {
      const items = end.roundUsed.join(', ');
      this.say(t('automation.gearTrip.roundUsed', { items }), items);
    }
    this.next(trip);
  }

  private next(trip: Trip): void {
    if (this.trip !== trip) return;
    trip.stop += 1;
    this.toStop(trip, this.planner.current());
  }

  /** The bought items put on, then the trip is over. */
  private wear(trip: Trip, state: CharacterState): void {
    trip.stage = 'wearing';
    const expiresAt = this.now() + tuning().supplies.expiresMs;
    const bought = planBuys(trip.plan).filter((buy) => trip.bought.includes(buy.name));
    const plan = this.planner.wearing(bought, state);
    for (const said of clashNotices(plan.clashes)) this.say(said, said);
    const unsent = offerEach(this.queue, plan.commands, (command) => ({
      command,
      priority: 'probe',
      coalesceKey: `gear:wear:${command}`,
      expiresAt,
      reason: t('automation.gearTrip.reasonWear')
    }));
    if (unsent.length > 0) {
      const commands = unsent.join(', ');
      this.say(t('automation.gearTrip.notWorn', { commands }), commands);
    }
    this.end(null);
  }

  /** Over: `why` null is the trip done. */
  private end(why: string | null): void {
    const trip = this.trip;
    if (trip === null) return;
    this.handover.cancel();
    this.withdrawal.cancel();
    this.reading.cancel();
    this.trip = null;
    if (trip.held) this.planner.release();
    const ended =
      why ??
      t('automation.gearTrip.done', {
        bought: trip.bought.length,
        wanted: trip.plan.stops.reduce(
          (sum, stop) => sum + (stop.kind === 'shop' ? stop.items.length : 0),
          0
        )
      });
    if (why === null) this.events.notice?.(ended);
    else this.say(t('automation.gearTrip.ended', { why }), why);
    // The run's way is over, done or stopped short: auto-combat back on, as *Run it*'s end does (todo 145).
    if (trip.combatOff) this.planner.combatOnAfterRun(why === null);
    trip.stage = 'ended';
    this.last = this.progressOf(trip, ended, why === null);
    this.events.gearTrip?.(this.last);
  }

  private publish(trip: Trip): void {
    this.events.gearTrip?.(this.progressOf(trip, null));
  }

  private progressOf(trip: Trip, ended: string | null, done = false): GearTripProgress {
    return {
      plan: trip.plan,
      stop: trip.stop,
      stage: trip.stage,
      run: trip.run,
      bought: [...trip.bought],
      missed: [...trip.missed],
      ended,
      done
    };
  }

  /** A refusal or a setback, said and traced. */
  private say(message: string, refused: string): void {
    this.events.notice?.(message);
    this.trace(refused);
  }

  /** A refusal in the activity log only. */
  private trace(refused: string): void {
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.gearTrip.because'),
      acted: false,
      refused
    });
  }
}

/** The rows that were sold, one for each name in `gone`: two rows can share a name. */
function soldOf(items: readonly GearBuy[], gone: readonly string[]): GearBuy[] {
  const left = [...gone];
  return items.filter((buy) => {
    const at = left.indexOf(buy.name);
    if (at === -1) return false;
    left.splice(at, 1);
    return true;
  });
}
