/**
 * Sorting the ganghouse (the palette's *Sort the ganghouse*, the user's ask,
 * 2026-12-05): laps of the house's storage rooms in walking order (`RoomRound`).
 * In each room one bare `search`, then a `drop` for each item this run carried
 * in for that room, then a `get` for each item lying there whose category's
 * room is another, as many as the free weight holds (`Handover`, the pack the
 * confirmation). A lap that moves nothing ends it; so do `maxLaps`. Only what
 * the run picked up is ever dropped. An item no one realm row answers to is
 * left and said once. Started only standing in a ganghouse or at its door,
 * from the Automations card or the palette, and stopped from either. A
 * run away, being attacked with auto-combat off, leaving the realm, a death,
 * the switch and the player's stop end it. See `mudengine-automation` ›
 * `parts/gear.md` › *Sorting the ganghouse*.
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
import { homeOf, type HouseSortPlan, type SortPlace } from '../../shared/houseSort';
import { sameItem } from '../../shared/items';
import { SORT_OFF, type SortView } from '../../shared/tasks';
import type { RoomId } from '../../shared/world';

export interface HouseSortPlanner
  extends RoundLegs, TripGuards, HandoverPlanner, Omit<CollectPlanner, 'fighting'> {
  current(): CharacterState;
  /** Turns the master switch on for the walk, as the palette's *Go to* does; its refusal, or null. */
  switchedOnFor(start: () => string | null): string | null;
  /** The house the character stands in and its pins, or why there is none. */
  plan(): HouseSortPlan | string;
  /** Where an item lying in `room` belongs. */
  placeOf(item: ItemEntity, room: RoomId): SortPlace;
  /** The room's name, as the realm states it. */
  nameOf(room: RoomId): string;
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

type Stage = 'between' | 'searching' | 'dropping' | 'taking';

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

export class HouseSort implements SessionModule {
  private run: Run | null = null;
  private readonly handover: Handover;
  private readonly collect: Collect;
  private readonly report: TripReport;

  constructor(
    private enabled: boolean,
    queue: CommandQueue,
    private readonly planner: HouseSortPlanner,
    private readonly events: HouseSortEvents = {},
    now: () => number = () => Date.now()
  ) {
    const because = (): string => t('automation.houseSort.because');
    this.report = new TripReport(events, 'sort the ganghouse', 'house-sort', because, now);
    this.handover = new Handover(queue, planner, { ended: (end, s) => this.handed(end, s) }, now);
    const searched = { ended: (end: CollectEnd, s: CharacterState) => this.searched(end, s) };
    this.collect = new Collect(queue, planner, searched, now);
  }

  configure(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.finish(t('automation.houseSort.endedSwitchedOff'), false);
  }

  reset(): void {
    this.handover.cancel();
    this.collect.cancel();
    this.run = null;
    this.events.changed?.();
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
      status: run.stage === 'between' ? 'walking' : run.stage,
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

  /** The player's stop, through `Travel.stopMoving`, a death or a walk back for a member. */
  stop(why: string): void {
    const carried = this.run?.carried.map((each) => each.name) ?? [];
    this.finish(
      carried.length === 0
        ? t('automation.houseSort.endedStopped', { why })
        : t('automation.houseSort.endedStoppedCarrying', { why, items: carried.join(', ') }),
      false
    );
  }

  abandon(why: string): void {
    this.stop(why);
  }

  onBlock(block: Block): void {
    if (this.run !== null) this.collect.onBlock(block);
  }

  onCharacter(state: CharacterState): void {
    const run = this.run;
    if (run === null) return;
    const ended = tripEndedBy(this.planner, state);
    if (ended !== null) {
      this.finish(words().ended[ended], false);
      return;
    }
    if (run.stage === 'searching') this.collect.onCharacter(state);
    else if (run.stage === 'dropping' || run.stage === 'taking') this.handover.onCharacter(state);
    if (this.run !== run || run.stage !== 'between') return;
    if (!run.round.between || tripHeld(this.planner, state)) return;
    run.round.between = false;
    this.next(run);
  }

  onWalkEnded(arrived: boolean, reason: string | null): void {
    const run = this.run;
    if (run === null || !run.round.walking) return;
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
      said: new Set()
    };
    this.run = run;
    const starting = t('automation.houseSort.starting', {
      rooms: plan.rooms.length,
      pinned: plan.layout.pins.length,
      spare: plan.layout.spare.map((room) => this.planner.nameOf(room)).join(', ')
    });
    this.report.decided(starting, true);
    this.events.changed?.();
    this.next(run);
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

  /** In a room of the lap: one bare search first, since a hidden pile is listed only by one. */
  private arrive(run: Run, room: RoomId): void {
    this.enter(run, 'searching');
    run.room = room;
    const { searchMs } = tuning().houseSort;
    const started = this.collect.start(
      {
        to: room,
        items: [],
        search: { times: 1, reason: t('automation.houseSort.reasonSearch') },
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
    const drops = run.carried.filter((each) => each.to === run.room).map((each) => each.name);
    if (drops.length === 0) {
      this.take(run, run.room, state);
      return;
    }
    this.enter(run, 'dropping');
    const place = this.planner.nameOf(run.room);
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
  }

  /**
   * A `get` for each copy lying here whose category's room is another, in
   * floor order, as many as the free weight holds. An unread weight caps
   * nothing, and the first `get` the pack does not confirm ends the room's
   * take (`You cannot carry that much!`); what is left waits for the next lap.
   */
  private take(run: Run, room: RoomId, state: CharacterState): void {
    this.enter(run, 'taking');
    run.taking = new Map();
    const wanted: Array<{ name: string; count: number }> = [];
    const heavy: string[] = [];
    let load = this.load(run, state);
    for (const pile of [...state.room.items, ...state.room.hidden]) {
      const to = this.destination(run, pile, room);
      if (to === null || wanted.some((each) => sameItem(each.name, pile.name))) continue;
      const lying = pile.count ?? 1;
      const fits = countThatFits(load, state.inventory.encumbranceMax, pile.encumbrance ?? null);
      const count = fits === null ? lying : Math.min(lying, fits);
      if (count < lying) heavy.push(pile.name);
      if (count === 0) continue;
      if (load !== null && pile.encumbrance !== undefined) load += count * pile.encumbrance;
      wanted.push({ name: pile.name, count });
      run.taking.set(pile.name, { to, weight: pile.encumbrance ?? null });
    }
    if (heavy.length > 0) {
      const place = this.planner.nameOf(room);
      this.say(t('automation.houseSort.tooHeavy', { items: heavy.join(', '), place }));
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
        reason: (item) => t('automation.houseSort.reasonTake', { item }),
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

  /** The room a pile here goes to, or null where it stays; an unknown one said once. */
  private destination(run: Run, pile: ItemEntity, room: RoomId): RoomId | null {
    if (pile.gettable === false) return null;
    const place = this.planner.placeOf(pile, room);
    switch (place.kind) {
      case 'stays':
        return null;
      case 'unknown':
        this.once(run, pile.name, t('automation.houseSort.unknown', { item: pile.name }));
        return null;
      case 'home': {
        const home = homeOf(run.plan.layout, place.category);
        if (home === null) {
          this.once(run, pile.name, t('automation.houseSort.noRoom', { item: pile.name }));
          return null;
        }
        return home === room ? null : home;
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
    if (run === null || run.room === null || end.kind !== 'handed') return;
    const room = run.room;
    const failed = [...end.unanswered, ...end.unsent];
    const place = this.planner.nameOf(room);
    if (run.stage === 'dropping') {
      for (const name of [...end.gone, ...failed]) {
        const at = run.carried.findIndex((each) => each.name === name && each.to === room);
        if (at === -1) continue;
        const [copy] = run.carried.splice(at, 1);
        if (end.gone.includes(name)) run.unlisted -= copy?.weight ?? 0;
      }
      this.moved(run, end.gone.length);
      if (end.gone.length > 0) {
        this.say(t('automation.houseSort.dropped', { items: end.gone.join(', '), place }));
      }
      if (failed.length > 0) {
        run.stuck.push(...failed);
        this.say(t('automation.houseSort.notDropped', { items: failed.join(', '), place }));
      }
      this.take(run, room, state);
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
    if (end.gone.length > 0) {
      this.say(t('automation.houseSort.took', { items: end.gone.join(', '), place }));
    }
    if (failed.length > 0) {
      this.say(t('automation.houseSort.notTaken', { items: failed.join(', '), place }));
    }
    this.roomDone(run, room);
  }

  private moved(run: Run, count: number): void {
    run.movedThisLap += count;
    run.moved += count;
  }

  /** The room done: on to the next now, or on the next line once nothing holds the character. */
  private roomDone(run: Run, room: RoomId): void {
    if (this.run !== run) return;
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
    const carried = run.carried.map((each) => each.name);
    if (run.movedThisLap === 0 && carried.length === 0 && run.stuck.length === 0) {
      this.finish(
        t('automation.houseSort.done', { moved: run.moved, laps: run.lap }),
        run.moved > 0
      );
      return;
    }
    if (run.movedThisLap === 0 || run.lap >= tuning().houseSort.maxLaps) {
      this.finish(
        t('automation.houseSort.endedCarrying', {
          laps: run.lap,
          moved: run.moved,
          items: [...carried, ...run.stuck].join(', ')
        }),
        run.moved > 0
      );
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

  /** The sort over: what came of it said and traced. What it still carries stays in the pack. */
  private finish(said: string, acted: boolean): void {
    const run = this.run;
    this.run = null;
    this.handover.cancel();
    this.collect.cancel();
    if (run === null) return;
    this.report.decided(said, acted);
    this.events.changed?.();
  }

  private refuse(why: string): string {
    this.report.refused(t('automation.houseSort.refused', { why }));
    return why;
  }
}
