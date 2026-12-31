/**
 * Finding a monster that lairs in several rooms (the palette's *Find*, the
 * player's ask): its lair rooms in the navigation engine's order
 * (`MobFindPlan`), one walk per room, and the find over in the first room
 * the monster stands in, the walk ended there. Where the way to the next
 * room passes a lair still to see, the walk stops there first. A leg a fight
 * or a hold ended short is planned again once; a room the walk still cannot
 * reach is passed over. A run away, being attacked with auto-combat off,
 * leaving the realm, a death, the player's stop and three rooms missed in a
 * row end it. What happens once it is found is auto-combat's, as for any
 * monster met. Asked to look first, every room is looked into before the step
 * and the walk ends in the room before the monster's (`walk/LookAhead.ts`).
 * See `mudengine-automation` › *Finding a monster walks its lairs until it is
 * seen*.
 */
import type { SessionModule } from './Module';
import { RoomRound, type RoundLegs } from './RoomRound';
import { tripEndedBy, tripHeld, tripRefusal, type TripEnd, type TripRefusal } from './tripGuards';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { CharacterState, Room, RoomOccupant } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { MobFindEnding, MobFindPlan, MobFindPreview } from '../../shared/mobFind';
import type { Route, RoomId, RouteStep } from '../../shared/world';
import type { StepLook } from './walk/LookAhead';

export interface MobFinderPlanner extends Omit<RoundLegs, 'walk'> {
  /** Hands the route to the walker as a leg, `look` reading each room before its step. Its refusal, or null. */
  walk(route: Route, look: StepLook | null): string | null;
  /** Ends the walk under way: the monster is here. */
  stopWalk(reason: string): void;
  /** Turns the master switch on for the walk, as the palette's *Go to* does; its refusal, or null. */
  switchedOnFor(start: () => string | null): string | null;
  /** The monster's lair rooms from here, in walking order, or why there is no find. */
  plan(name: string): MobFindPlan | string;
  /** The room's name, as the realm states it. */
  nameOf(room: RoomId): string;
  /** Whether the monster, as the realm spells it, is one of a room's occupants. */
  present(mob: string, occupants: readonly RoomOccupant[]): boolean;
  /** Auto-combat fights what attacks: on, with the master switch. */
  fightsBack(): boolean;
  moveInFlight(): boolean;
  walking(): boolean;
  looping(): boolean;
  /** Another trip has the character. */
  busy(): boolean;
  /** The character is running away. */
  escaping(): boolean;
  /** A fight here, or one auto-combat is about to open. */
  fighting(): boolean;
}

export interface MobFinderEvents {
  notice?: NoticeSink;
  decided?(decision: SafetyDecision): void;
}

interface Run {
  plan: MobFindPlan;
  round: RoomRound;
  /** The lairs a look could not see into, so not entered. */
  readonly unseen: Set<RoomId>;
  /** A room on the way was walked into unseen: the first is printed, the rest recorded. */
  unseenSaid: boolean;
}

const ACTION = 'find a monster';
const DECISION = 'mob-find';

export class MobFinder implements SessionModule {
  private run: Run | null = null;

  constructor(
    private enabled: boolean,
    private readonly planner: MobFinderPlanner,
    private readonly events: MobFinderEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.finish('switched-off', t('automation.mobFind.endedSwitchedOff'));
  }

  reset(): void {
    this.run = null;
  }

  get busy(): boolean {
    return this.run !== null;
  }

  /** The walk a find of this monster would take, for the dialog, or why there is none. */
  preview(name: string): MobFindPreview {
    const plan = this.planner.plan(name);
    if (typeof plan === 'string') return { refused: plan };
    const names = (rooms: readonly RoomId[]): string[] =>
      rooms.map((room) => this.planner.nameOf(room));
    return {
      mob: plan.mob,
      regenHours: plan.regenHours,
      rooms: names(plan.rooms),
      steps: plan.steps,
      unreached: names(plan.unreached),
      combatOff: !this.planner.fightsBack()
    };
  }

  /**
   * Starts the find; its refusal, said and traced, or null once under way.
   * `lookFirst` looks into every room before entering it and stops in the
   * room before the monster's.
   */
  start(name: string, state: CharacterState, lookFirst = false): string | null {
    const why = this.whyNot(state);
    if (why !== null) return this.refuse(name, why);
    const plan = this.planner.plan(name);
    if (typeof plan === 'string') return this.refuse(name, plan);
    // A walk the player sends the character on turns the master switch on.
    const refused = this.planner.switchedOnFor(() => this.begin(plan, state, lookFirst));
    return refused === null ? null : this.refuse(plan.mob, refused);
  }

  /** The player's stop, through `Travel.stopMoving`: ended before the walk's end is heard. */
  stop(reason: string): void {
    this.finish('stopped', t('automation.mobFind.endedStopped', { why: reason }));
  }

  /** A death: the lairs are somewhere else now. */
  abandon(): void {
    this.finish('died', t('automation.mobFind.endedDied'));
  }

  onCharacter(state: CharacterState): void {
    const run = this.run;
    if (run === null) return;
    const ended = tripEndedBy(this.planner, state);
    if (ended !== null) {
      this.finish(ended, this.endWords(ended));
      return;
    }
    if (this.seen(run, state) || !run.round.between || tripHeld(this.planner, state)) return;
    run.round.between = false;
    this.next(run);
  }

  onWalkEnded(arrived: boolean, reason: string | null, state: CharacterState): void {
    const run = this.run;
    if (run === null || !run.round.walking) return;
    const ended = run.round.walkEnded(arrived, reason);
    if (this.seen(run, state)) return;
    if (ended?.kind === 'here') this.notThere(run, ended.room);
    else if (ended?.kind === 'missed') this.missed(run, ended.room, ended.why);
    if (this.run === run) run.round.between = true;
  }

  private begin(plan: MobFindPlan, state: CharacterState, lookFirst: boolean): string | null {
    if (!this.enabled) return t('automation.mobFind.refusalSwitchedOff');
    const { planner } = this;
    const look: StepLook | null = lookFirst ? (step, room) => this.ahead(run, step, room) : null;
    const legs: RoundLegs = {
      here: () => planner.here(),
      routeTo: (room) => planner.routeTo(room),
      walk: (route) => planner.walk(route, look)
    };
    const round = new RoomRound(plan.rooms, legs);
    const run: Run = { plan, round, unseen: new Set(), unseenSaid: false };
    this.run = run;
    const said = { mob: plan.mob, rooms: plan.rooms.length, steps: plan.steps };
    this.events.notice?.(
      lookFirst
        ? t('automation.mobFind.startingLook', said)
        : t('automation.mobFind.starting', said),
      DECISION
    );
    if (!this.seen(run, state)) this.next(run);
    return null;
  }

  /**
   * The room ahead as the look read it: why the walk ends short of it, or null
   * to step in. The monster there ends the find. A lair that could not be seen
   * may hold it, so it is not entered: the leg ends, and the round plans it
   * again once and then passes it over. Any other room unseen is walked into.
   */
  private ahead(run: Run, step: RouteStep, room: Room | null): string | null {
    if (this.run !== run) return null;
    const { mob, rooms } = run.plan;
    if (room !== null) {
      if (!this.planner.present(mob, room.occupants)) {
        run.unseen.delete(step.to);
        return null;
      }
      const said = { mob, room: step.name, direction: step.direction };
      this.finish('found', t('automation.mobFind.foundAhead', said));
      return t('automation.mobFind.whyStoppedAhead', said);
    }
    if (rooms.includes(step.to)) {
      run.unseen.add(step.to);
      return t('automation.mobFind.whyUnseen', { room: step.name });
    }
    this.events.notice?.(
      t('automation.mobFind.unseen', { room: step.name }),
      run.unseenSaid ? 'look-ahead-unseen' : DECISION
    );
    run.unseenSaid = true;
    return null;
  }

  /** The monster is here: the walk ends in this room and the find is over. */
  private seen(run: Run, state: CharacterState): boolean {
    if (!this.planner.present(run.plan.mob, state.room.occupants)) return false;
    const here = this.planner.here();
    if (this.planner.walking()) {
      this.planner.stopWalk(t('automation.mobFind.whyStopped', { mob: run.plan.mob }));
    }
    this.finish(
      'found',
      here === null
        ? t('automation.mobFind.foundHere', { mob: run.plan.mob })
        : t('automation.mobFind.found', { mob: run.plan.mob, room: this.planner.nameOf(here) })
    );
    return true;
  }

  /** The find's words for what ended it (`tripEndedBy`). */
  private endWords(end: TripEnd): string {
    switch (end) {
      case 'left-realm':
        return t('automation.mobFind.endedLeftRealm');
      case 'ran-away':
        return t('automation.mobFind.endedRanAway');
      case 'attacked':
        return t('automation.mobFind.endedAttacked');
      default: {
        const never: never = end;
        return never;
      }
    }
  }

  private whyNot(state: CharacterState): string | null {
    const why = tripRefusal(this.planner, state, this.run !== null);
    return why === null ? null : this.refusalWords(why);
  }

  /** The find's words for why it cannot start (`tripRefusal`). */
  private refusalWords(why: TripRefusal): string {
    switch (why) {
      case 'not-in-realm':
        return t('automation.mobFind.refusalNotInRealm');
      case 'running':
        return t('automation.mobFind.refusalRunning');
      case 'fighting':
        return t('automation.mobFind.refusalFighting');
      case 'looping':
        return t('automation.mobFind.refusalLooping');
      case 'busy':
        return t('automation.mobFind.refusalBusy');
      default: {
        const never: never = why;
        return never;
      }
    }
  }

  /** The walk to the next lair not yet seen, stopping first at one it passes. */
  private next(run: Run): void {
    // Each pass marks a room done or starts a walk, so this ends.
    while (this.run === run) {
      const step = run.round.step();
      switch (step.kind) {
        case 'over':
          this.finish('not-found', this.notFoundWords(run));
          return;
        // Standing in it already, and the monster is not here: seen.
        case 'here':
          this.notThere(run, step.room);
          continue;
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

  /** Every lair done with: in none of them, or perhaps in one that could not be seen into. */
  private notFoundWords({ plan: { mob }, unseen }: Run): string {
    if (unseen.size === 0) return t('automation.mobFind.endedNotFound', { mob });
    const rooms = [...unseen].map((room) => this.planner.nameOf(room)).join(', ');
    return t('automation.mobFind.endedUnseen', { mob, rooms });
  }

  private notThere(run: Run, room: RoomId): void {
    run.round.visited(room);
    run.unseen.delete(room);
    this.events.notice?.(
      t('automation.mobFind.notThere', {
        mob: run.plan.mob,
        room: this.planner.nameOf(room),
        done: run.round.done.size,
        rooms: run.plan.rooms.length
      }),
      DECISION
    );
  }

  private missed(run: Run, room: RoomId, why: string | null): void {
    // The walk reached a lair it could not see into: no sign that the way is lost.
    const reached = run.unseen.has(room);
    const inARow = reached ? 0 : run.round.passedOver(room);
    if (reached) run.round.visited(room);
    const place = this.planner.nameOf(room);
    this.events.notice?.(
      why === null
        ? t('automation.mobFind.missedNoWay', { room: place })
        : t('automation.mobFind.missed', { room: place, why }),
      DECISION
    );
    if (inARow >= tuning().mobFind.missedInARow) {
      this.finish('missed', t('automation.mobFind.endedMissed', { missed: inARow }));
    }
  }

  /** The find over: what came of it said and traced. */
  private finish(ending: MobFindEnding, said: string): void {
    const run = this.run;
    this.run = null;
    if (run === null) return;
    this.events.notice?.(said, DECISION);
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.mobFind.because', { mob: run.plan.mob }),
      acted: ending === 'found'
    });
  }

  private refuse(mob: string, why: string): string {
    const sentence = t('automation.mobFind.refused', { mob, why });
    this.events.notice?.(sentence, DECISION);
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.mobFind.because', { mob }),
      acted: false,
      refused: sentence
    });
    return why;
  }
}
