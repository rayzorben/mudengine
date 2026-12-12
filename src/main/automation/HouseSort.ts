/**
 * Sorting the ganghouse (the user's ask, 2026-12-05): laps of the house's
 * storage rooms in walking order (`RoomRound`). In each room `searches` bare
 * searches, a `drop` for each item this run carried in for that room, then a
 * `get` for each item lying there whose category's room is another, as many
 * as fit under `loadShare` of the weight limit by the realm's own weights
 * (`Handover`, the pack the confirmation). What a search turned up in its own
 * room is picked up and dropped there, so it lies in the open (the user,
 * 2026-12-11). A lap that moves nothing ends it.
 * Only what a run picked up is ever dropped, and every ending in the realm
 * drops it all where the character stands; what an ending could not drop is
 * kept in the character's record and dropped first by the next sort. Started
 * from the Automations card or the palette, standing in a ganghouse or at its
 * door. See `mudengine-automation` › `parts/gear.md` › *Sorting the ganghouse*.
 */
import { Collect, type CollectEnd, type CollectPlanner } from './Collect';
import type { CommandQueue } from './CommandQueue';
import { copies, Handover, type HandoverEnd, type HandoverPlanner } from './Handover';
import type { SessionModule } from './Module';
import { RoomRound, type RoundLegs } from './RoomRound';
import { tripEndedBy, tripHeld, tripRefusal, type TripGuards } from './tripGuards';
import { TripReport, type TripReportEvents, type TripWords } from './tripReport';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import { countThatFits } from '../../shared/carrying';
import type { CharacterState } from '../../shared/character';
import type { ItemEntity } from '../../shared/entities';
import type { ReportItem } from '../../shared/houseReport';
import { homeOf, type HouseSortPlan, type SortPlace } from '../../shared/houseSort';
import { countedEntries, countedList } from '../../shared/items';
import { lyingIn } from '../../shared/lying';
import { carriedCount } from '../../shared/supplies';
import { SORT_OFF, type SortView } from '../../shared/tasks';
import type { RoomId } from '../../shared/world';

/** What a sort that ended still held, kept in the character's record. */
export interface SortLeftovers {
  /** A name for each copy an ended sort left in the pack. */
  recall(): readonly string[];
  keep(names: readonly string[]): void;
}

/** The house's report, written as the sort goes (`HouseReport`). */
export interface SortReport {
  /** A sort has started: the rooms as planned, each keeping what the last report listed. */
  begin(plan: HouseSortPlan): void;
  /** The sort has finished in `room`, whose floor holds `items`. */
  seen(room: RoomId, items: readonly ReportItem[]): void;
}

export interface HouseSortPlanner
  extends RoundLegs, TripGuards, HandoverPlanner, Omit<CollectPlanner, 'fighting'> {
  current(): CharacterState;
  /** Turns the master switch on for the walk, as the palette's *Go to* does; its refusal, or null. */
  switchedOnFor(start: () => string | null): string | null;
  /** The house the character stands in and its pins, or why there is none. */
  plan(): HouseSortPlan | string;
  /** Where an item lying in `room` belongs. */
  placeOf(item: ItemEntity, room: RoomId): SortPlace;
  /** What one copy weighs by its realm row, or null where the realm does not say. */
  weightOf(item: ItemEntity): number | null;
  /** The room's name, as the realm states it. */
  nameOf(room: RoomId): string;
  /**
   * A room a bare Enter asked for is still to print (the walker's nudge). A
   * `search` sent ahead of it has its answer read as that room's floor
   * (Festus, 2026-12-06 20:23:11), so the search waits.
   */
  rereadOwed(): boolean;
  leftovers: SortLeftovers;
  report: SortReport;
}

export interface HouseSortEvents extends TripReportEvents {
  /** The card's view moved (`view`). */
  changed?(): void;
}

/** One copy the run carries, the room it goes to, and what it weighs where the realm says. */
interface Carried {
  name: string;
  to: RoomId;
  weight: number | null;
}

/** Where a copy asked for in a room's take goes, and its weight. */
type Taking = Omit<Carried, 'name'>;

/**
 * `arriving` waits out a room still owed before the search; `uncovering` drops
 * what a search turned up in its own room; `dumping` drops everything held.
 */
type Stage =
  'between' | 'arriving' | 'searching' | 'dropping' | 'taking' | 'uncovering' | 'dumping';

/** The view's word for each stage: the card draws a walk, a search, a drop or a pick-up. */
const STATUS: Record<Stage, SortView['status']> = {
  between: 'walking',
  arriving: 'walking',
  searching: 'searching',
  dropping: 'dropping',
  taking: 'taking',
  uncovering: 'dropping',
  dumping: 'dumping'
};

interface Run {
  plan: HouseSortPlan;
  round: RoomRound;
  lap: number;
  stage: Stage;
  /** The room the search, drop or take is in. */
  room: RoomId | null;
  carried: Carried[];
  /** Where the copies asked for in this room's take go, a name each. */
  taking: Map<string, Taking>;
  /**
   * The load the last listing stated, and the weight picked up less the
   * weight dropped since: the server states the load only in a listing, so a
   * run counting from the listing alone asks for more than the pack holds.
   */
  stated: number | null;
  unlisted: number;
  /** Gets and drops this lap. */
  movedThisLap: number;
  moved: number;
  /** Copies whose drop the pack did not show: carried on, never tried again. */
  stuck: string[];
  /** Names said once already: unknown, or a category with no room. */
  said: Set<string>;
  /** What the run says once its last drops are done; null while it sorts. */
  ending: { said: string; acted: boolean } | null;
  /** When the wait for an owed room began (`arriving`). */
  arrivingAt: number;
}

const KEY = 'house-sort';

/** The sort's words for what ends it and why it will not start. */
function words(): TripWords {
  return {
    ended: {
      'left-realm': t('automation.houseSort.endedLeftRealm'),
      'ran-away': t('automation.houseSort.endedRanAway'),
      attacked: t('automation.houseSort.endedAttacked')
    },
    refused: {
      'not-in-realm': t('automation.houseSort.refusalNotInRealm'),
      running: t('automation.houseSort.refusalRunning'),
      fighting: t('automation.houseSort.refusalFighting'),
      looping: t('automation.houseSort.refusalLooping'),
      busy: t('automation.houseSort.refusalBusy')
    }
  };
}

/** The copies of `names` the pack holds, a name each: no more of one than it lists. */
function heldOf(names: readonly string[], state: CharacterState): string[] {
  return copies(
    countedEntries(names).map(({ name, count }) => ({
      name,
      count: Math.min(count, carriedCount(state, name))
    }))
  );
}

export class HouseSort implements SessionModule {
  private run: Run | null = null;
  private readonly handover: Handover;
  private readonly collect: Collect;
  private readonly report: TripReport;
  /** Reads the deadlines while a run is on: a wait the server answers with silence ends on it. */
  private poll: ReturnType<typeof setInterval> | null = null;

  constructor(
    private enabled: boolean,
    queue: CommandQueue,
    private readonly planner: HouseSortPlanner,
    private readonly events: HouseSortEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    const because = (): string => t('automation.houseSort.because');
    this.report = new TripReport(events, 'sort the ganghouse', 'house-sort', because, now);
    this.handover = new Handover(queue, planner, { ended: (end, s) => this.handed(end, s) }, now);
    const searched = { ended: (end: CollectEnd, s: CharacterState) => this.searched(end, s) };
    this.collect = new Collect(queue, planner, searched, now);
  }

  configure(enabled: boolean): void {
    this.enabled = enabled;
    // Nothing goes out with the switch off, so what is carried is kept for the next sort.
    if (!enabled) this.finish(t('automation.houseSort.endedSwitchedOff'), false);
  }

  reset(): void {
    this.handover.cancel();
    this.collect.cancel();
    this.run = null;
    this.stopPoll();
    this.events.changed?.();
  }

  dispose(): void {
    this.stopPoll();
  }

  get busy(): boolean {
    return this.run !== null;
  }

  /** The run as the Automations card draws it. */
  get view(): SortView {
    const run = this.run;
    if (run === null) return SORT_OFF;
    return {
      id: 'house-sort',
      on: true,
      status: STATUS[run.stage],
      lap: run.lap,
      moved: run.moved,
      carried: run.carried.length
    };
  }

  /** Starts the sort; its refusal, said and traced, or null once under way. */
  start(state: CharacterState): string | null {
    const why = tripRefusal(this.planner, state, this.run !== null);
    if (why !== null) return this.refuse(words().refused[why]);
    const plan = this.planner.plan();
    if (typeof plan === 'string') return this.refuse(plan);
    // A walk the player sends the character on turns the master switch on.
    const refused = this.planner.switchedOnFor(() => this.begin(plan));
    return refused === null ? null : this.refuse(refused);
  }

  /**
   * The player's stop, through `Travel.stopMoving`: everything the run holds
   * is dropped here first. A second stop ends that too.
   */
  stop(why: string): void {
    const run = this.run;
    if (run === null) return;
    const said = t('automation.houseSort.endedStopped', { why });
    if (run.ending !== null) this.finish(run.ending.said, run.ending.acted);
    else this.conclude(run, said, false);
  }

  /**
   * A death, a walk back for a member, following a leader: the character is
   * leaving or has left the house, so nothing is dropped and what the run
   * holds is kept for the next sort.
   */
  abandon(why: string): void {
    this.finish(t('automation.houseSort.endedStopped', { why }), false);
  }

  onBlock(block: Block): void {
    const run = this.run;
    if (run === null) return;
    this.collect.onBlock(block);
    // `You cannot carry that much!` names no command; the `get` in flight is the one refused.
    if (block.type === 'command-refused' && run.stage === 'taking') {
      this.handover.refused(this.planner.current());
    }
  }

  onCharacter(state: CharacterState): void {
    const run = this.run;
    if (run === null) return;
    const ended = tripEndedBy(this.planner, state);
    if (ended !== null) {
      this.finish(words().ended[ended], false);
      return;
    }
    switch (run.stage) {
      case 'arriving': {
        // The owed room printed, or `searchMs` passed without it: the search goes either way.
        const waited = this.now() - run.arrivingAt >= tuning().houseSort.searchMs;
        if (run.room !== null && (waited || !this.planner.rereadOwed())) {
          this.search(run, run.room);
        }
        break;
      }
      case 'searching':
        this.collect.onCharacter(state);
        break;
      case 'dropping':
      case 'taking':
      case 'uncovering':
      case 'dumping':
        this.handover.onCharacter(state);
        break;
      case 'between':
        break;
      default: {
        const never: never = run.stage;
        return never;
      }
    }
    if (this.run !== run || run.stage !== 'between') return;
    if (!run.round.between || tripHeld(this.planner, state)) return;
    run.round.between = false;
    this.next(run);
  }

  onWalkEnded(arrived: boolean, reason: string | null): void {
    const run = this.run;
    // A walk ending under the last drops is nobody's room to search.
    if (run === null || !run.round.walking || run.stage === 'dumping') return;
    const ended = run.round.walkEnded(arrived, reason);
    if (ended?.kind === 'here') {
      this.arrive(run, ended.room);
      return;
    }
    if (ended?.kind === 'missed') this.missed(run, ended.room, ended.why);
    if (this.run === run) run.round.between = true;
  }

  private begin(plan: HouseSortPlan): string | null {
    if (!this.enabled) return t('automation.houseSort.refusalSwitchedOff');
    const run: Run = {
      plan,
      round: new RoomRound(plan.rooms, this.planner),
      lap: 1,
      stage: 'between',
      room: null,
      carried: [],
      taking: new Map(),
      stated: null,
      unlisted: 0,
      movedThisLap: 0,
      moved: 0,
      stuck: [],
      said: new Set(),
      ending: null,
      arrivingAt: 0
    };
    this.run = run;
    const starting = t('automation.houseSort.starting', {
      rooms: plan.rooms.length,
      pinned: plan.layout.pins.length,
      spare: plan.layout.spare.map((room) => this.planner.nameOf(room)).join(', ')
    });
    this.report.decided(starting, true);
    this.planner.report.begin(plan);
    this.stopPoll();
    this.poll = setInterval(
      () => this.onCharacter(this.planner.current()),
      tuning().houseSort.pollMs
    );
    this.poll.unref?.();
    this.events.changed?.();
    /*
     * What a sort that ended left in the pack is put down here; the laps
     * carry it to its rooms. A pack no listing has read says nothing of what
     * is held, so the record is carried whole and dropped at this run's end.
     */
    const recalled = this.planner.leftovers.recall();
    const state = this.planner.current();
    const left = state.inventory.listedAt === null ? [] : heldOf(recalled, state);
    run.stuck = state.inventory.listedAt === null ? [...recalled] : left;
    if (left.length > 0) this.dump(run, left);
    else this.next(run);
    return null;
  }

  /** The walk to the next room of the lap, or the lap's end. */
  private next(run: Run): void {
    // Each pass marks a room done, starts a walk or a search, so this ends.
    while (this.run === run) {
      const step = run.round.step();
      switch (step.kind) {
        case 'over':
          this.lapOver(run);
          return;
        case 'here':
          this.arrive(run, step.room);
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

  /** In a room of the lap: the search, once no room a bare Enter asked for is still to print. */
  private arrive(run: Run, room: RoomId): void {
    run.room = room;
    if (!this.planner.rereadOwed()) {
      this.search(run, room);
      return;
    }
    run.arrivingAt = this.now();
    this.enter(run, 'arriving');
    this.say(t('automation.houseSort.waitingForRoom', { place: this.planner.nameOf(room) }));
  }

  /**
   * The bare searches first, since a hidden pile is listed only by one and
   * each rolls every hidden copy (`Collect.search`): Festus's key room showed
   * `3 dragon key`, then `2 dragon key` (2026-12-12 03:29:43).
   */
  private search(run: Run, room: RoomId): void {
    this.enter(run, 'searching');
    const { searchMs, searches } = tuning().houseSort;
    const started = this.collect.start(
      {
        to: room,
        items: [],
        search: { times: searches, reason: t('automation.houseSort.reasonSearch') },
        key: `${KEY}-search`,
        reason: (item) => t('automation.houseSort.reasonTake', { item }),
        collectMs: searchMs,
        expiresMs: searchMs
      },
      this.planner.current()
    );
    if (started.kind === 'here') return;
    // Standing in the room, the search starts here; anything else is a room it is no longer in.
    this.say(t('automation.houseSort.leftRoom', { place: this.planner.nameOf(room) }));
    this.roomDone(run, room);
  }

  private searched(_end: CollectEnd, state: CharacterState): void {
    const run = this.run;
    if (run === null || run.stage !== 'searching' || run.room === null) return;
    if (this.planner.here() !== run.room) {
      this.say(t('automation.houseSort.leftRoom', { place: this.planner.nameOf(run.room) }));
      this.roomDone(run, run.room);
      return;
    }
    if (!this.drop(run, run.room, 'dropping', state)) this.take(run, run.room, state);
  }

  /** A `drop` for each copy the run carries for this room; false where it carries none. */
  private drop(
    run: Run,
    room: RoomId,
    stage: 'dropping' | 'uncovering',
    state: CharacterState
  ): boolean {
    const drops = run.carried.filter((each) => each.to === room).map((each) => each.name);
    if (drops.length === 0) return false;
    this.enter(run, stage);
    const place = this.planner.nameOf(room);
    this.handover.start(
      {
        at: null,
        verb: 'drop',
        items: drops,
        key: `${KEY}-drop`,
        reason: (item) => t('automation.houseSort.reasonDrop', { item, place }),
        confirmMs: tuning().houseSort.confirmMs
      },
      state
    );
    return true;
  }

  /**
   * A `get` for each copy lying here whose category's room is another, in
   * floor order, as many as fit under `loadShare` of the limit by the realm's
   * weights; the rest waits for a later lap, once what is carried has been put
   * down. A weight the realm does not state caps nothing, and the first `get`
   * the server refuses ends the room's take.
   *
   * What a search turned up and this room keeps is taken too, to be dropped
   * here in the open (`uncovering`). A `get` takes the open copies of a name
   * first, so where the room lists the name in the open as well, every copy
   * is taken or none: fewer would pick up and put down open copies each lap.
   */
  private take(run: Run, room: RoomId, state: CharacterState): void {
    this.enter(run, 'taking');
    run.taking = new Map();
    const wanted: Array<{ name: string; count: number }> = [];
    let waiting = 0;
    let load = this.load(run, state);
    const max = state.inventory.encumbranceMax;
    const limit = max === null ? null : Math.floor(max * tuning().houseSort.loadShare);
    for (const { pile, open, found } of lyingIn(state.room)) {
      const to = this.destination(run, pile, room, found > 0);
      if (to === null) continue;
      const lying = open + found;
      const weight = this.planner.weightOf(pile) ?? pile.encumbrance ?? null;
      const fits = countThatFits(load, limit, weight);
      const whole = to === room && open > 0;
      const fitting = fits === null ? lying : Math.min(lying, fits);
      const count = whole && fitting < lying ? 0 : fitting;
      waiting += whole && count === 0 ? found : lying - count;
      if (count === 0) continue;
      if (load !== null && weight !== null) load += count * weight;
      wanted.push({ name: pile.name, count });
      run.taking.set(pile.name, { to, weight });
    }
    if (waiting > 0) {
      const place = this.planner.nameOf(room);
      this.say(t('automation.houseSort.tooHeavy', { count: waiting, place }));
    }
    if (wanted.length === 0) {
      this.roomDone(run, room);
      return;
    }
    this.handover.start(
      {
        at: null,
        verb: 'get',
        items: copies(wanted),
        key: `${KEY}-get`,
        reason: (item) =>
          run.taking.get(item)?.to === room
            ? t('automation.houseSort.reasonUncover', { item })
            : t('automation.houseSort.reasonTake', { item }),
        receives: true,
        endsAtRefusal: true,
        confirmMs: tuning().houseSort.confirmMs
      },
      state
    );
  }

  /** The load now: the listing's figure and what the run has moved since it was stated. */
  private load(run: Run, state: CharacterState): number | null {
    const stated = state.inventory.encumbrance;
    if (stated !== run.stated) {
      run.stated = stated;
      run.unlisted = 0;
    }
    return stated === null ? null : stated + run.unlisted;
  }

  private enter(run: Run, stage: Stage): void {
    run.stage = stage;
    this.events.changed?.();
  }

  /**
   * The room a pile here goes to, or null where it is left as it lies; an
   * unknown one said once. `found`, a search turned copies of it up, and this
   * room is the answer wherever no other is: they are put down in the open.
   * What the realm places in the room is left hidden.
   */
  private destination(run: Run, pile: ItemEntity, room: RoomId, found: boolean): RoomId | null {
    if (pile.gettable === false) return null;
    const here = found ? room : null;
    const place = this.planner.placeOf(pile, room);
    switch (place.kind) {
      case 'stays':
        return null;
      case 'unknown':
        if (!found)
          this.once(run, pile.name, t('automation.houseSort.unknown', { item: pile.name }));
        return here;
      case 'home': {
        const home = homeOf(run.plan.layout, place.category);
        if (home === null) {
          if (!found)
            this.once(run, pile.name, t('automation.houseSort.noRoom', { item: pile.name }));
          return here;
        }
        return home === room ? here : home;
      }
      default: {
        const never: never = place;
        return never;
      }
    }
  }

  /** What a room's drops or gets came to. */
  private handed(end: HandoverEnd, state: CharacterState): void {
    const run = this.run;
    if (run === null || end.kind !== 'handed') return;
    const failed = [...end.unanswered, ...end.unsent];
    if (run.stage === 'dumping') {
      this.dumped(run, end.gone, failed);
      return;
    }
    if (run.room === null) return;
    const room = run.room;
    const place = this.planner.nameOf(room);
    if (run.stage === 'dropping' || run.stage === 'uncovering') {
      const uncovered = run.stage === 'uncovering';
      for (const name of [...end.gone, ...failed]) {
        const at = run.carried.findIndex((each) => each.name === name && each.to === room);
        if (at === -1) continue;
        const [copy] = run.carried.splice(at, 1);
        if (end.gone.includes(name)) run.unlisted -= copy?.weight ?? 0;
      }
      this.moved(run, end.gone.length);
      if (end.gone.length > 0) {
        this.say(t('automation.houseSort.dropped', { items: this.listed(end.gone), place }));
      }
      if (failed.length > 0) {
        run.stuck.push(...failed);
        this.say(t('automation.houseSort.notDropped', { items: this.listed(failed), place }));
      }
      this.keep(run);
      if (uncovered) this.roomDone(run, room);
      else this.take(run, room, state);
      return;
    }
    if (run.stage !== 'taking') return;
    for (const name of end.gone) {
      const taking = run.taking.get(name);
      if (taking === undefined) continue;
      run.carried.push({ name, ...taking });
      run.unlisted += taking.weight ?? 0;
    }
    this.moved(run, end.gone.length);
    this.keep(run);
    if (end.gone.length > 0) {
      this.say(t('automation.houseSort.took', { items: this.listed(end.gone), place }));
    }
    if (failed.length > 0) {
      this.say(t('automation.houseSort.notTaken', { items: this.listed(failed), place }));
    }
    // What a search turned up in its own room goes down again here, in the open.
    if (!this.drop(run, room, 'uncovering', state)) this.roomDone(run, room);
  }

  private moved(run: Run, count: number): void {
    run.movedThisLap += count;
    run.moved += count;
  }

  private listed(names: readonly string[]): string {
    return countedList(names).join(', ');
  }

  /** Every copy the run holds, a name each: what it carries and what would not drop. */
  private held(run: Run): string[] {
    return [...run.carried.map((each) => each.name), ...run.stuck];
  }

  /** The record of what the run holds, so a sort the link ends is not forgotten. */
  private keep(run: Run): void {
    this.planner.leftovers.keep(this.held(run));
  }

  /** A `drop` for each of `names` where the character stands. */
  private dump(run: Run, names: readonly string[]): void {
    this.handover.cancel();
    this.collect.cancel();
    run.room = this.planner.here();
    this.enter(run, 'dumping');
    this.handover.start(
      {
        at: null,
        verb: 'drop',
        items: names,
        key: `${KEY}-dump`,
        reason: (item) => t('automation.houseSort.reasonDump', { item }),
        confirmMs: tuning().houseSort.confirmMs
      },
      this.planner.current()
    );
  }

  /** The dump done: the run over where it was ending, else the first lap. */
  private dumped(run: Run, gone: readonly string[], failed: readonly string[]): void {
    const place = run.room === null ? '' : this.planner.nameOf(run.room);
    if (gone.length > 0) {
      this.say(t('automation.houseSort.dumped', { items: this.listed(gone), place }));
    }
    if (run.room !== null) this.reportRoom(run, run.room);
    if (run.ending !== null) {
      run.carried = [];
      run.stuck = [...failed];
      this.finish(run.ending.said, run.ending.acted);
      return;
    }
    run.stuck = [...failed];
    this.keep(run);
    if (failed.length > 0) {
      this.say(t('automation.houseSort.notDropped', { items: this.listed(failed), place }));
    }
    this.enter(run, 'between');
    run.room = null;
    if (tripHeld(this.planner, this.planner.current())) run.round.between = true;
    else this.next(run);
  }

  /**
   * The room's floor as the sort leaves it, open and found, into the house's
   * report: each pile with the room its kind is kept in where that is another.
   * Nothing where the character no longer stands in the room.
   */
  private reportRoom(run: Run, room: RoomId): void {
    if (this.planner.here() !== room) return;
    const { items, hidden } = this.planner.current().room;
    const listed = (pile: ItemEntity, found: boolean): ReportItem => {
      const place = pile.gettable === false ? null : this.planner.placeOf(pile, room);
      const home = place?.kind === 'home' ? homeOf(run.plan.layout, place.category) : null;
      return {
        name: pile.name,
        count: pile.count ?? 1,
        hidden: found,
        belongs: home === room ? null : home,
        unknown: place?.kind === 'unknown'
      };
    };
    this.planner.report.seen(room, [
      ...items.map((pile) => listed(pile, false)),
      ...hidden.map((pile) => listed(pile, true))
    ]);
  }

  /** The room done: on to the next now, or on the next line once nothing holds the character. */
  private roomDone(run: Run, room: RoomId): void {
    if (this.run !== run) return;
    this.reportRoom(run, room);
    this.enter(run, 'between');
    run.room = null;
    run.round.visited(room);
    if (tripHeld(this.planner, this.planner.current())) run.round.between = true;
    else this.next(run);
  }

  /**
   * Past the lap's last room. Nothing moved and nothing carried is sorted; a
   * lap that moved nothing while copies are still carried has nowhere left
   * to put them; otherwise another lap, up to `maxLaps`.
   */
  private lapOver(run: Run): void {
    const carried = this.held(run);
    if (run.movedThisLap === 0 && carried.length === 0) {
      this.finish(
        t('automation.houseSort.done', { moved: run.moved, laps: run.lap }),
        run.moved > 0
      );
      return;
    }
    if (run.movedThisLap === 0 || run.lap >= tuning().houseSort.maxLaps) {
      const said = t('automation.houseSort.endedLaps', { laps: run.lap, moved: run.moved });
      this.conclude(run, said, run.moved > 0);
      return;
    }
    run.lap += 1;
    run.movedThisLap = 0;
    run.round = new RoomRound(run.plan.rooms, this.planner);
    this.say(t('automation.houseSort.lap', { lap: run.lap, carried: carried.length }));
    this.events.changed?.();
    this.next(run);
  }

  private missed(run: Run, room: RoomId, why: string | null): void {
    run.round.passedOver(room);
    const place = this.planner.nameOf(room);
    this.say(
      why === null
        ? t('automation.houseSort.missedNoWay', { place })
        : t('automation.houseSort.missed', { place, why })
    );
  }

  private once(run: Run, name: string, sentence: string): void {
    const key = name.toLowerCase();
    if (run.said.has(key)) return;
    run.said.add(key);
    this.say(sentence);
  }

  private say(sentence: string): void {
    this.report.say(sentence);
  }

  /**
   * An ending the character is still in the house for: everything the run
   * holds is dropped where it stands, then the run is over (the user,
   * 2026-12-06: a sort that fails leaves nothing of the house in the pack).
   */
  private conclude(run: Run, said: string, acted: boolean): void {
    const state = this.planner.current();
    const names = heldOf(this.held(run), state);
    if (names.length === 0 || !this.enabled || state.phase !== 'in-game') {
      this.finish(said, acted);
      return;
    }
    run.ending = { said, acted };
    this.dump(run, names);
  }

  /** The sort over: what came of it said and traced, and what it still holds kept and said. */
  private finish(said: string, acted: boolean): void {
    const run = this.run;
    this.run = null;
    this.handover.cancel();
    this.collect.cancel();
    this.stopPoll();
    if (run === null) return;
    this.report.decided(said, acted);
    const left = this.held(run);
    this.planner.leftovers.keep(left);
    if (left.length > 0) {
      this.say(t('automation.houseSort.stillCarrying', { items: this.listed(left) }));
    }
    this.events.changed?.();
  }

  private stopPoll(): void {
    if (this.poll === null) return;
    clearInterval(this.poll);
    this.poll = null;
  }

  private refuse(why: string): string {
    this.report.refused(t('automation.houseSort.refused', { why }));
    return why;
  }
}
