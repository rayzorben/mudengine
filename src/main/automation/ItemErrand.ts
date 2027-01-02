/**
 * Going and getting the thing a route needs (todo 07, 2026-09-13).
 *
 * A route that crosses a keyed door already says what it needs — `Route.walls`
 * where this plan itself crosses it, `hazards[].needs` where a room's spell
 * wants something carried (`itemsWanted` reads both). This closes the loop: the
 * realm knows where an item comes from (a shop that stocks it, a monster that
 * drops it), so the client goes and gets it and then walks the route that
 * wanted it.
 *
 * Two shapes and one ending. **Bought**: a session supply row with a floor of
 * one, through the errand that already knows how to walk to a counter, read a
 * `list` and confirm a `You just bought …`. **Found**: a loop over the rooms
 * the realm says its droppers live in, with the item's name added to what the
 * character picks up for as long as the errand runs, until the pack holds it.
 * Either way the owed route is walked afterwards and it is said which of the
 * two happened — because a key is worth keeping and a thing bought for one
 * door is not.
 *
 * Every refusal is said and traced (`SafetyDecision`, action `collect`). See
 * `mudengine-automation` § *A route that needs an item goes and gets it*.
 */
import { planRefusalWords, type PlannedFetch, type PlanRefusal } from '../../shared/navigation';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { HeldSwitchPort } from '../../shared/automationSwitches';
import { fightIsRunning, type CharacterState } from '../../shared/character';
import { BOUGHT_ROW, type SupplyItem } from '../../shared/packConfig';
import type { Loop } from '../../shared/loops';
import { carriedCount } from '../../shared/supplies';
import type {
  BuyingPlace,
  DropSources,
  ItemAsk,
  NextDoor,
  RoamedRoom,
  RoomId,
  Route
} from '../../shared/world';
import { CombatForFetch } from './CombatForFetch';
import { noteListing, packAfter, packAgain, packCheck, type PackCheck } from './PackAfter';
import type { SessionModule } from './Module';
import { Retries } from './Retries';

/**
 * Where the realm says an item comes from: the counters, and the lairs with
 * the two facts a refusal needs beside them (`DropSources`).
 */
export interface ItemSources extends DropSources {
  /**
   * The counters that stock it, least out of the way first.
   *
   * **Rooms, not names.** A shop name is what the item index holds and what a
   * card prints; it is not somewhere to walk to, because one shop row stands in
   * several rooms — and handing a name to the shopping errand meant it asked
   * `shopPlace` to resolve it and was refused for the ambiguity (reported
   * 2026-09-16: *2 rooms hold a shop called Boat Launch*, said to a character
   * whose route walked through one of them).
   */
  shops: readonly BuyingPlace[];
  /**
   * Rooms where saying something gets it, nearest first — a script's handover
   * or a room script that summons a dropper (todo 806). `WorldGraph.itemAsks`.
   */
  asks: readonly ItemAsk[];
  /**
   * Why the words that give it give this character none, so `asks` leaves
   * them out: a quest step it is not known to be at, or an item they take
   * that is not carried (`asksShut`, `navigation/sources.ts`).
   */
  shut?: Extract<PlanRefusal, { kind: 'unearned' | 'wants' }>;
}

export interface ItemPlanner {
  here(): RoomId | null;
  /**
   * Where the realm says this item comes from, from where the character stands
   * on the way to `to` — the counters by what stopping at each would add to
   * that journey, the lairs nearest first.
   */
  sourcesOf(item: { id: number; name: string }, to: RoomId | null): ItemSources;
  /**
   * The one source a plan chose for an item, in the same shape; null where the
   * world database no longer has the room or counter the plan went to.
   */
  sourcesFrom(planned: PlannedFetch): ItemSources | null;
  /**
   * Hand a one-off supply row to the shopping errand. Returns its refusal, or
   * null once it is walking. The row is never written to the player's file.
   */
  buy(row: SupplyItem): string | null;
  /** Whether the shopping errand is still on this row. */
  buying(): boolean;
  /** End the shopping errand: the pack got the item on the way, so the counter is not needed. */
  stopBuying(reason: string): void;
  /**
   * The room next door a hunt steps out to and back from, where `mob` is
   * `room`'s own resident: walking in is what brings it back. Null otherwise.
   */
  stepOut(room: RoomId, mob: string): NextDoor | null;
  /**
   * The rooms round `room` its resident `mob` can have walked off to, in
   * walking order. Empty where `mob` stays put or is not the resident.
   */
  roamed(room: RoomId, mob: string): readonly RoamedRoom[];
  /** Run a loop filed nowhere, as the hunt does. */
  runLoop(loop: Loop): string | null;
  looping(): boolean;
  /** How many times the running lap has come round its list (`LoopProgress.laps`). */
  laps(): number;
  /**
   * The lap is stopped for the party (a member's `@wait`, a member resting, a
   * walk back), which walks it on by itself once the party is ready.
   */
  partyHolds(): boolean;
  stopLoop(reason: string): void;
  /** The session's held switches: a lair or a summons is a fight, and auto-combat is turned on for it. */
  switches: Pick<HeldSwitchPort, 'on' | 'set'>;
  /**
   * Take this by name while the errand runs — session-scoped, never the file.
   * With `from`, asked for the moment a monster of that name dies.
   */
  alsoTake(name: string, from?: string): void;
  /** Fight this by name while the errand runs, whatever the odds: the plan chose it. */
  fightFor(mob: string): void;
  stopFighting(mob: string): void;
  stopTaking(name: string): void;
  /** The route the player asked for, walked — or run (todo 06) — once the pack holds the item. */
  walk(route: Route, run: boolean): string | null;
  /** Whether the player's own supply list names this item, so it is kept. */
  kept(name: string): boolean;
  /** Walk to one room, as a leg. Null once walking, or when already there. */
  walkTo(room: RoomId): string | null;
  /** Whether a walk is under way. */
  walking(): boolean;
  /** Send what is said for the item, in the room it is said in. Whether the queue took it. */
  say(command: string, onSent: () => void): boolean;
  /** Whether that phrase is still waiting in the queue — its lapse is the only clock on it. */
  saying(): boolean;
  /** Ask for the pack listing that answers a handover (`PackAfter`). Whether the queue took it. */
  listPack(onSent: () => void): boolean;
  /** Take back a phrase or a listing still waiting in the queue. */
  takeBack(): void;
}

export interface ItemEvents {
  notice?(message: string): void;
  decided?(decision: SafetyDecision): void;
}

/** An item to fetch: one, or `count` in the pack (a light for a long dark way, todo 11). */
export interface Wanted {
  id: number;
  name: string;
  count?: number;
  /** Fetched to see by on a dark way rather than for a door, which the sentences say. */
  dark?: boolean;
  /** Where the navigation engine planned to get it: the errand goes there and nowhere else. */
  from?: PlannedFetch;
}

/** The items a plan fetches, each to be fetched where the plan gets it. */
export function wantedFrom(fetches: readonly PlannedFetch[]): Wanted[] {
  return fetches.map((planned) => ({ ...planned.step.item, from: planned }));
}

/** What the trace says the item was wanted for. */
function wantedFor(item: Wanted): string {
  return item.dark === true
    ? t('automation.collect.becauseDark', { item: item.name })
    : t('automation.collect.becauseDoor', { item: item.name });
}

/**
 * Why no lair gets the item, where no counter or ask does either. Which of
 * them it is, since each sends the player somewhere different
 * (`mudengine-automation` › *A route that needs an item goes and gets it*). A
 * sentence about placement names only the droppers the realm places;
 * *nowhere* is never said of a monster it does.
 */
function whyNoLair(sources: ItemSources): string {
  if (sources.droppers.length === 0) return t('automation.collect.refusalNoSource');
  const placed = sources.droppers.filter((dropper) => dropper.placed > 0);
  const mobs = (placed.length > 0 ? placed : sources.droppers)
    .map((dropper) => dropper.mob)
    .join(', ');
  return placed.length > 0
    ? t('automation.collect.refusalDropperUnreachable', { mobs })
    : t('automation.collect.refusalDropperUnplaced', { mobs });
}

/** Whether the pack holds fewer of `item` than are wanted. */
function short(state: CharacterState, item: Wanted): boolean {
  return carriedCount(state, item.name) < (item.count ?? 1);
}

/**
 * `owes` is the route walked once the pack holds the thing — or null for a
 * quest run's fetch (todo 103), which wants the item and nothing walked
 * afterwards: the run plans its own next leg from wherever the errand ends.
 * `rest` is what the way still wants after the item in hand: a way can ask for
 * several things, and walking it with the first alone stops at the second.
 */
type Phase =
  | { kind: 'idle' }
  | { kind: 'buying'; item: Wanted; rest: Wanted[]; owes: Route | null; run: boolean }
  | {
      kind: 'hunting';
      item: Wanted;
      rest: Wanted[];
      owes: Route | null;
      run: boolean;
      /**
       * A resident's room, walked back into from next door or from the rooms
       * around it: each time the lap comes round (`laps` seen so far) is one
       * pass that did not get it.
       */
      resident: ResidentHunt | null;
      /** In the pack with the lap stopped for the party, and said: the hunt ends once the wait does. */
      got?: true;
    }
  /**
   * Going to say something for it (todo 806): walking to `place`, then —
   * `said` — waiting for the pack to hold it: a handover read off listings
   * asked after the phrase for `walk.handoverDelayMs` (`pack`, todos 814,
   * 765), a summons off the loot that follows the fight for `walk.errandAskMs`.
   */
  | {
      kind: 'asking';
      item: Wanted;
      rest: Wanted[];
      owes: Route | null;
      run: boolean;
      place: ItemAsk;
      /**
       * Until when a walk there that was refused is tried again, for an item
       * after the first: the one before it can come mid-fight. Null once under way.
       */
      setOffBy: number | null;
      said: boolean;
      /** Copies in the pack when it is said: one more, still short of the count, and it is said again. */
      had: number;
      /** When the queue first refused the phrase, which bounds the retrying. */
      refusedAt: number | null;
      pack: PackCheck;
    }
  /**
   * The pack holds it and the way is still being offered to the walker.
   *
   * Its own phase because the handover is not instant: collecting is a loop,
   * and a loop steps on without waiting for the server to confirm what it
   * picked up, so at the moment the pack holds the thing there is a move of
   * this client's own still on the wire and `Walker.start` refuses to plan
   * across it. The last refusal is said only if the window runs out.
   */
  | { kind: 'delivering'; item: Wanted; owes: Route; run: boolean; until: number };

/**
 * The hunt at a resident's room: whether it goes round the rooms the resident
 * walks off to or only steps out next door, the passes left, and the laps seen
 * since the camp was first reached. Counted only from there: a hunt
 * started next door joins the lap at the step-out room, and its first walk in
 * comes round the list before anything has been fought.
 */
interface ResidentHunt {
  mob: string;
  camp: RoomId;
  room: string;
  roams: boolean;
  /** The lap count when the camp was first reached; null until then. */
  laps: number | null;
  /** Copies in the pack at the last pass: one more, and the tries start over. */
  had: number;
  tries: Retries;
}

const ACTION = 'collect';

export class ItemErrand implements SessionModule {
  private phase: Phase = { kind: 'idle' };
  /** The way owed while an item is started on: its first leg is planned before the phase holds it. */
  private starting: Route | null = null;
  /** The monsters this errand has combat fight whatever the odds: a planned source's. See `give`. */
  private fought: readonly string[] = [];
  private readonly combat: CombatForFetch;

  constructor(
    private readonly planner: ItemPlanner,
    private readonly events: ItemEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    this.combat = new CombatForFetch({ switches: planner.switches, notice: events.notice });
  }

  reset(): void {
    this.give();
    this.combat.forget();
    this.phase = { kind: 'idle' };
  }

  /** Whether an errand of this kind is running. */
  get running(): boolean {
    return this.phase.kind !== 'idle';
  }

  /** Whether the item is hunted by a lap: one the party stopped is waited for (`onCharacter`). */
  get byLap(): boolean {
    return this.phase.kind === 'hunting';
  }

  /** The way walked once the pack holds the items; null while idle or fetching for no walk. */
  get owed(): Route | null {
    return this.phase.kind === 'idle' ? this.starting : this.phase.owes;
  }

  /**
   * Go and get one item and walk nowhere after (the palette's and the item
   * card's *Acquire*). A press, so a pack that already holds it is answered
   * rather than left silent as `collect` does for a quest run.
   */
  acquire(item: Wanted, state: CharacterState): string | null {
    if (!short(state, item))
      return t('automation.collect.refusalAlreadyCarried', { item: item.name });
    return this.collect([item], null, state);
  }

  /**
   * Go and get every one of `items`, one after another, then walk `owes`.
   *
   * Returns a refusal for the window that asked — this is a press, so the
   * person is looking at the answer — and null once something is under way.
   * **The pack is asked first**: what the character already carries is not
   * fetched again, and a way whose every item is in the pack is walked now,
   * which is the commonest case for a key collected on an earlier trip. Each
   * item is fetched once: the list is the way's, deduplicated by id. `run` is
   * *Run it*, carried to the walk the errand ends in. `walkIt` is the route
   * panel's *Walk it*, whose way is walked with auto-combat on.
   */
  collect(
    items: readonly Wanted[],
    owes: Route | null,
    state: CharacterState,
    run = false,
    walkIt = false
  ): string | null {
    if (this.phase.kind !== 'idle') return t('automation.collect.refusalBusy');
    if (state.phase !== 'in-game') return t('automation.collect.refusalNotInRealm');
    this.combat.begin(walkIt);
    const missing = [...new Map(items.map((item) => [item.id, item])).values()].filter((item) =>
      short(state, item)
    );
    const first = missing[0];
    if (first === undefined) {
      if (owes === null) return null;
      const refused = this.planner.walk(owes, run);
      return refused ?? null;
    }
    // Every item checked before the first is fetched: a way walked for the
    // first can leave the character where only the second gets it out. A
    // planned item was judged by the plan, which is the one judge of it.
    const unobtainable = this.firstUnobtainable(
      missing.filter((item) => item.from === undefined),
      state
    );
    if (unobtainable !== null) return this.refuse(unobtainable.item, unobtainable.why);
    const gone = missing.find(
      (item) => item.from !== undefined && this.planner.sourcesFrom(item.from) === null
    );
    if (gone !== undefined) return this.refusePlanGone(gone);
    // Said once, up front, where there is more than one: the errand is then a
    // list, and a player watching it fetch the first thing should know it is
    // not the last.
    if (missing.length > 1) {
      this.events.notice?.(
        t('automation.collect.several', { items: missing.map((item) => item.name).join(', ') })
      );
    }
    return this.fetch(first, missing.slice(1), owes, run);
  }

  /**
   * The first of `items` the pack lacks that cannot be got, and why, or null
   * where each has a counter, an ask, or a placed dropper combat would fight.
   * A dropper out of reach from here still counts: an earlier item can open the
   * way to it. Asks nothing of the server. A trip plans its keys with the
   * navigation engine first; this is the errand's own check before it sets off.
   */
  private firstUnobtainable(
    items: readonly Wanted[],
    state: CharacterState
  ): { item: Wanted; why: string } | null {
    for (const item of items) {
      if (!short(state, item)) continue;
      const sources = this.planner.sourcesOf(item, null);
      if (sources.shops.length + sources.asks.length + sources.lairs.length > 0) continue;
      // Placed, so somewhere a route can reach; a summoned one's summoner may be out of reach for good.
      if (sources.droppers.some((dropper) => dropper.placed > 0)) continue;
      // The plan's own sentence for it, so the errand and the route panel say the same.
      if (sources.shut !== undefined && sources.droppers.length === 0) {
        return { item, why: planRefusalWords(sources.shut, t) };
      }
      return {
        item,
        why: t('automation.collect.refusalNoWayToGet', { item: item.name, why: whyNoLair(sources) })
      };
    }
    return null;
  }

  /**
   * Where to get an item: the plan's source, else the realm's, chosen by how
   * far off the road the errand walks afterwards is rather than by how near
   * each is to where the character happens to be standing.
   */
  private sourcesFor(item: Wanted, owes: Route | null): ItemSources | null {
    return item.from === undefined
      ? this.planner.sourcesOf(item, owes?.steps.at(-1)?.to ?? null)
      : this.planner.sourcesFrom(item.from);
  }

  /** Start on one item, with `rest` still to come after it, its first leg planned for the way owed (`owed`). */
  private fetch(
    item: Wanted,
    rest: Wanted[],
    owes: Route | null,
    run: boolean,
    later = false
  ): string | null {
    this.starting = owes;
    try {
      return this.startOn(item, rest, owes, run, later);
    } finally {
      this.starting = null;
    }
  }

  /** `later` is an item after the first: nobody is at a window to press again, so a refused walk waits. */
  private startOn(
    item: Wanted,
    rest: Wanted[],
    owes: Route | null,
    run: boolean,
    later: boolean
  ): string | null {
    const sources = this.sourcesFor(item, owes);
    if (sources === null) return this.refusePlanGone(item);
    /*
     * **Bought before found**, where both are known: a counter is a fixed
     * price and a walk, and a drop is a fight and a chance. The player's own
     * supply list is what makes a found item worth keeping afterwards, which
     * is the other half of this decision.
     */
    const counter = sources.shops[0];
    if (counter !== undefined) {
      /*
       * **Addressed by room, never by name.** `at` is the field the item
       * panel's own shop picker writes and the one `shopRoom` resolves without
       * asking anything further; a `shop` with no `at` sends the errand back
       * through `shopPlace`, which refuses a name standing in several rooms —
       * correctly, for a name a *person* typed, and uselessly here, where the
       * room is the thing that was just chosen. The name rides along for the
       * sentence the errand says.
       */
      const row: SupplyItem = {
        name: item.name,
        min: item.count ?? 1,
        max: item.count ?? 1,
        shop: counter.shop,
        at: { map: counter.map, room: counter.room },
        ...BOUGHT_ROW
      };
      const refused = this.planner.buy(row);
      if (refused !== null) return this.refuse(item, refused);
      /*
       * Taken off the floor on the way too: a `search` on the road to the
       * Gypsy Man listed `rope and grapple here`, the character stepped over
       * it and walked on to the counter (reported 2026-10-20). The name is on
       * the take list for as long as the trip runs, as a hunt's is, and the
       * pack holding it ends the trip (`deliver`).
       */
      this.planner.alsoTake(item.name);
      this.phase = { kind: 'buying', item, rest, owes, run };
      /*
       * Two literal calls rather than one sentence with a figure that is
       * sometimes zero: *0 steps off the way* is a number where the reader
       * wants a fact, and a counter the route already walks through is the
       * whole point of choosing by the detour.
       */
      this.events.notice?.(
        counter.detour === 0
          ? t('automation.collect.buyingOnTheWay', {
              item: item.name,
              shop: counter.shop,
              room: counter.roomName
            })
          : t('automation.collect.buying', {
              item: item.name,
              shop: counter.shop,
              room: counter.roomName,
              detour: counter.detour
            })
      );
      return null;
    }
    /*
     * **Asked before hunted** (todo 806): a handover or a summoning script is
     * one place and one phrase, and a lair is a lap of fights on a chance. A
     * summons is still a fight — the statue has to die for the gate key — but
     * one fight in one known room.
     */
    const ask = sources.asks[0];
    if (ask !== undefined) {
      if (ask.summons !== undefined) this.combat.lend(ask.summons, item.name);
      const refused = this.planner.walkTo(ask.room);
      if (refused !== null && !later) return this.refuse(item, refused);
      // A summoned dropper's loot is picked up for as long as the errand runs.
      if (ask.summons !== undefined) this.planner.alsoTake(item.name);
      this.fightPlanned(item, [ask.summons]);
      this.phase = {
        kind: 'asking',
        item,
        rest,
        owes,
        run,
        place: ask,
        setOffBy: refused === null ? null : this.now() + tuning().walk.errandHandoverMs,
        said: false,
        had: 0,
        refusedAt: null,
        pack: packCheck()
      };
      if (refused === null) this.sayAsking(item, ask);
      else {
        this.events.notice?.(
          t('automation.collect.askingWaits', {
            item: item.name,
            room: ask.roomName,
            why: refused
          })
        );
      }
      return null;
    }
    const lair = sources.lairs[0];
    if (lair === undefined) return this.refuse(item, whyNoLair(sources));
    this.combat.lend(lair.mob, item.name);
    /*
     * The loop is built from the realm's own rooms for those monsters, as the
     * Hunting card builds one, and filed nowhere. Its stops are every room
     * within reach that holds a dropper, nearest first.
     */
    const stops = sources.lairs.map((room) => ({ room: `${room.name} ${room.id}` }));
    /*
     * One room whose own resident drops it: standing there brings nothing
     * back, so the lap is that room and the room next door, and every time
     * it comes round is a pass that did not get the item (the floating key's
     * golden lion key, the user, 2026-12-12).
     */
    const lone = sources.lairs.length === 1 && lair.via === undefined;
    /*
     * And one that can walk off is looked for in the rooms around its own:
     * the werewolf with the large iron key stood two and three moves from
     * Dark Chamber while the lap stepped in and out of it (Soul and Yang,
     * 2026-12-28 and 29).
     */
    const roamed = lone ? this.planner.roamed(lair.id, lair.mob) : [];
    const out = lone && roamed.length === 0 ? this.planner.stepOut(lair.id, lair.mob) : null;
    for (const room of out === null ? roamed : [out])
      stops.push({ room: `${room.name} ${room.id}` });
    const loop: Loop = { name: t('automation.collect.loopName', { item: item.name }), stops };
    // Picked up while the errand runs, and only while it runs. What a resident
    // stepped out for drops can be gone in seconds, so it is asked for at the death.
    this.planner.alsoTake(item.name, out === null ? undefined : lair.mob);
    const resident =
      out === null && roamed.length === 0
        ? null
        : {
            mob: lair.mob,
            camp: lair.id,
            room: lair.name,
            roams: out === null,
            laps: null,
            had: 0,
            tries: new Retries(tuning().walk.stepOutTries)
          };
    // Running before the lap starts, so what a starting lap sets off (a light
    // bought for its rooms, `LightAhead.beforeLap`) sees this trip under way.
    this.phase = { kind: 'hunting', item, rest, owes, run, resident };
    this.fightPlanned(item, [lair.via, lair.mob]);
    const refused = this.planner.runLoop(loop);
    if (refused !== null) {
      this.give();
      this.phase = { kind: 'idle' };
      return this.refuse(item, refused);
    }
    // Three literal calls, as `buying` above: *0 steps away* is a number
    // where the reader wants a fact, and *1 steps* is not English. A dropper
    // only ever summoned is named with what summons it (todo 806).
    const mob =
      lair.via === undefined
        ? lair.mob
        : t('automation.collect.summonedBy', { mob: lair.mob, summoner: lair.via });
    const where = { item: item.name, mob, room: lair.name };
    if (out !== null) {
      this.events.notice?.(
        t('automation.collect.steppingOut', { ...where, out: out.name, way: out.way })
      );
      return null;
    }
    if (roamed.length > 0) {
      this.events.notice?.(
        t('automation.collect.lookingAround', { ...where, rooms: roamed.length })
      );
      return null;
    }
    this.events.notice?.(
      lair.steps === 0
        ? sources.lairs.length === 1
          ? t('automation.collect.campingHere', where)
          : t('automation.collect.huntingHere', where)
        : lair.steps === 1
          ? t('automation.collect.huntingNextDoor', where)
          : t('automation.collect.hunting', { ...where, steps: lair.steps })
    );
    return null;
  }

  private sayAsking(item: Wanted, ask: ItemAsk): void {
    const where = { item: item.name, say: ask.say, room: ask.roomName };
    this.events.notice?.(
      ask.steps === 0
        ? t('automation.collect.askingHere', where)
        : t('automation.collect.asking', { ...where, steps: ask.steps })
    );
  }

  /**
   * The walk to where the item is asked for, tried again until it starts: a
   * fight and the party's wait spend none of the window, and the refusal is
   * said once it is up.
   */
  private setOff(
    phase: Extract<Phase, { kind: 'asking' }>,
    by: number,
    state: CharacterState
  ): void {
    const { item, place } = phase;
    if (fightIsRunning(state) || this.planner.partyHolds()) {
      this.phase = { ...phase, setOffBy: this.now() + tuning().walk.errandHandoverMs };
      return;
    }
    const refused = this.planner.walkTo(place.room);
    if (refused === null) {
      this.phase = { ...phase, setOffBy: null };
      this.sayAsking(item, place);
    } else if (this.now() >= by) {
      this.fail(item, refused);
    }
  }

  /**
   * The player took the character somewhere else, or died: the errand is off.
   *
   * Said out loud, because an errand that stopped silently is a route the
   * player thinks is still owed.
   */
  abandon(reason: string): void {
    if (this.phase.kind === 'idle') return;
    const { item } = this.phase;
    if (this.phase.kind === 'asking') this.planner.takeBack();
    this.give();
    this.phase = { kind: 'idle' };
    this.refuse(item, t('automation.collect.abandoned', { item: item.name, why: reason }));
  }

  /** Every state change: has the pack got it yet? */
  onCharacter(state: CharacterState): void {
    if (this.phase.kind === 'idle') return;
    if (state.phase !== 'in-game') {
      this.abandon(t('automation.collect.whyLeftRealm'));
      return;
    }
    const { item, owes, run } = this.phase;
    /*
     * Still trying to hand the way over: try again from where the character
     * now stands. Every attempt re-plans, so this costs nothing until one
     * takes — and the refusal it is waiting out (a move of this client's own
     * still unanswered) clears the moment the room for it arrives.
     */
    if (this.phase.kind === 'delivering') {
      // The party's wait spends none of the window: the way goes once it is over.
      if (this.planner.partyHolds()) {
        this.phase = { ...this.phase, until: this.now() + tuning().walk.errandHandoverMs };
        return;
      }
      const refused = this.planner.walk(this.phase.owes, run);
      if (refused === null) {
        this.phase = { kind: 'idle' };
        this.combat.giveBack(true);
        return;
      }
      if (this.now() >= this.phase.until) {
        this.phase = { kind: 'idle' };
        this.events.notice?.(t('automation.collect.refusalRouteRefused', { why: refused }));
        this.combat.giveBack(false);
        return;
      }
      return;
    }
    if (!short(state, item)) {
      // Got with the lap stopped for the party: ending the lap now would stop a walk back for
      // a member, and the wait's end would walk a lap nothing is hunted by. It ends after.
      if (this.phase.kind === 'hunting' && !this.planner.looping() && this.planner.partyHolds()) {
        if (this.phase.got === undefined)
          this.events.notice?.(t('automation.collect.gotWhileWaiting', { item: item.name }));
        this.phase = { ...this.phase, got: true };
        return;
      }
      this.deliver(item, owes, run, state);
      return;
    }
    if (this.phase.kind === 'asking') {
      this.onAsking(this.phase, state);
      return;
    }
    /*
     * The shopping errand gave up — unsold, too dear, no route. It has already
     * said why in its own words, so this says only that the route is not being
     * walked, which is the fact the player is waiting on.
     */
    if (this.phase.kind === 'buying' && !this.planner.buying()) {
      this.give();
      this.phase = { kind: 'idle' };
      this.refuse(item, t('automation.collect.refusalNotBought', { item: item.name }));
      return;
    }
    if (this.passMissed(item, state)) return;
    /*
     * And the lap stopping means the fights are over one way or another,
     * unless the party stopped it: that stop walks the lap on by itself, and
     * reading it as the end left Rayzor's glass key hunt a lap with nothing
     * owed after it (2026-11-02, a `@wait` from Brakkle).
     */
    if (this.phase.kind === 'hunting' && !this.planner.looping() && !this.planner.partyHolds()) {
      this.give();
      this.phase = { kind: 'idle' };
      this.refuse(item, t('automation.collect.refusalLapStopped', { item: item.name }));
    }
  }

  /**
   * A resident's hunt: the lap came round again with the pack still short,
   * so the pass through the room failed and the walk back in is the retry.
   * Said each time, and past `walk.stepOutTries` the hunt ends out loud.
   * Whether it ended.
   */
  private passMissed(item: Wanted, state: CharacterState): boolean {
    if (this.phase.kind !== 'hunting' || this.phase.resident === null) return false;
    const resident = this.phase.resident;
    const laps = this.planner.laps();
    if (resident.laps === null) {
      if (this.planner.here() === resident.camp) {
        resident.laps = laps;
        resident.had = carriedCount(state, item.name);
      }
      return false;
    }
    if (laps <= resident.laps) return false;
    resident.laps = laps;
    const have = carriedCount(state, item.name);
    if (have > resident.had) {
      resident.had = have;
      resident.tries = new Retries(tuning().walk.stepOutTries);
      return false;
    }
    const words = { item: item.name, mob: resident.mob, room: resident.room };
    if (resident.tries.fail() === 'again') {
      const { failed: tries, most } = resident.tries;
      this.events.notice?.(
        resident.roams
          ? t('automation.collect.lookingAgain', { ...words, tries, most })
          : t('automation.collect.steppingBackIn', { ...words, tries, most })
      );
      return false;
    }
    this.give();
    this.phase = { kind: 'idle' };
    const spent = { ...words, tries: resident.tries.most };
    const why = resident.roams
      ? t('automation.collect.refusalNotAround', spent)
      : t('automation.collect.refusalTriesSpent', spent);
    this.planner.stopLoop(why);
    this.refuse(item, why);
    return true;
  }

  /**
   * The pack holds it: stop collecting, say which happened, and go on to the
   * next thing the way wants — or, with nothing left, walk on or run on.
   */
  private deliver(item: Wanted, owes: Route | null, run: boolean, state: CharacterState): void {
    const hunting = this.phase.kind === 'hunting';
    const buying = this.phase.kind === 'buying';
    const rest =
      this.phase.kind === 'buying' || this.phase.kind === 'hunting' || this.phase.kind === 'asking'
        ? this.phase.rest
        : [];
    this.give();
    this.phase = { kind: 'idle' };
    const gotIt = t('automation.collect.stoppedGotIt', { item: item.name });
    if (hunting) this.planner.stopLoop(gotIt);
    /*
     * A trip still walking to the counter is ended before the way is walked:
     * left running, the walk below would supersede its leg and the trip would
     * plan another leg back to the shop over the route just started. A trip
     * that has already finished (the `buy` is what put the item in the pack)
     * is left to its own sentence.
     */
    if (buying && this.planner.buying()) this.planner.stopBuying(gotIt);
    /*
     * **Which happened is worth saying.** A key the player's own supply list
     * names is kept — `supplies.items` lists `black star key` as *found* — and
     * a thing bought for one door is not, so the two sentences differ and each
     * says what the pack is now carrying around.
     */
    this.events.notice?.(
      this.planner.kept(item.name)
        ? t('automation.collect.gotAndKept', { item: item.name })
        : item.dark === true
          ? t('automation.collect.gotForTheDark', { item: item.name })
          : t('automation.collect.gotForTheDoor', { item: item.name })
    );
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: wantedFor(item),
      acted: true
    });
    // What the way still wants and the pack still lacks: something the last
    // errand picked up along the way is not fetched twice. A refusal there is
    // said by `fetch`, and the way is not walked.
    const still = rest.filter((next) => short(state, next));
    const next = still[0];
    if (next !== undefined) {
      this.fetch(next, still.slice(1), owes, run, true);
      return;
    }
    // Off again before anything but Walk it's way is walked: a run turning it off would turn it on at the end.
    if (owes === null || !this.combat.keepsForWalk) this.combat.giveBack(false);
    // Nothing owed: a quest run's fetch, which plans its own next leg.
    if (owes === null) return;
    /*
     * **Offered, not fired once.** The loop that just found this has a step on
     * the wire — it stepped on before the server confirmed the pick-up — so
     * the walker refuses to plan across the unanswered move, and a single
     * attempt meant the thing was collected and the way it was collected for
     * was never walked (the reported failure, 2026-09-14). Held instead and
     * tried again on every state until it takes, or until the window is up and
     * the refusal is a real one worth saying.
     */
    /*
     * Got while the party waits (the pick-up and a member's rest stop came in
     * one line): walking now would walk on without them, so the way waits.
     */
    const held = this.planner.partyHolds();
    if (held) this.events.notice?.(t('automation.collect.waitingForParty', { item: item.name }));
    else if (this.planner.walk(owes, run) === null) {
      this.combat.giveBack(true);
      return;
    }
    this.phase = {
      kind: 'delivering',
      item,
      owes,
      run,
      until: this.now() + tuning().walk.errandHandoverMs
    };
  }

  /**
   * Saying it once the character stands where it is said, and giving up when
   * it cannot be said or nothing comes of it. The pack holding the item is
   * read before this, by `onCharacter`, as for every other errand.
   */
  private onAsking(phase: Extract<Phase, { kind: 'asking' }>, state: CharacterState): void {
    const { item, place, pack } = phase;
    if (phase.setOffBy !== null) {
      this.setOff(phase, phase.setOffBy, state);
      return;
    }
    if (!phase.said) {
      if (this.planner.walking()) return;
      if (this.planner.here() !== place.room) {
        this.fail(item, t('automation.collect.refusalNotReached', { room: place.roomName }));
        return;
      }
      if (!this.planner.say(place.say, () => void (pack.sentAt = this.now()))) {
        /*
         * A refused enqueue is *not now*, never *never* (todo 113) — a held
         * stat screen refuses everything — but not for ever either: past the
         * errand's own window it is said, and nothing is walked.
         */
        const refusedAt = phase.refusedAt ?? this.now();
        if (this.now() - refusedAt >= tuning().walk.errandAskMs) {
          this.fail(item, t('automation.collect.refusalUnsent', { say: place.say }));
        } else if (phase.refusedAt === null) {
          this.phase = { ...phase, refusedAt };
        }
        return;
      }
      this.phase = { ...phase, said: true, had: carriedCount(state, item.name) };
      return;
    }
    // Still in the queue, or dropped from it: the queue's own lapse — its
    // expiry, or a held screen clearing it — is the only clock on that.
    if (pack.sentAt === null) {
      if (!this.planner.saying()) {
        this.fail(item, t('automation.collect.refusalUnsent', { say: place.say }));
      }
      return;
    }
    const nothing = t('automation.collect.refusalAskedNothing', {
      item: item.name,
      say: place.say
    });
    if (place.summons !== undefined) {
      // A summons is a fight before it is an item, and the loot sentence
      // keeps the pack true, so only the clock says nothing came of it.
      if (this.now() - pack.sentAt >= tuning().walk.errandAskMs) this.fail(item, nothing);
      return;
    }
    const now = this.now();
    const read = packAfter(pack, now, (onSent) => this.planner.listPack(onSent));
    if (read === 'unanswered') {
      this.fail(item, t('automation.collect.refusalPackUnread'));
      return;
    }
    if (read !== 'read') return;
    // One copy a phrase: the listing gained it, and more are wanted (a party's potions).
    if (carriedCount(state, item.name) > phase.had) {
      this.phase = { ...phase, said: false, refusedAt: null, pack: packCheck() };
      return;
    }
    /*
     * Our own listing lacks it. Asked again while a script could still be
     * holding its `giveitem` behind an `adddelay` (todo 814, `packAgain`),
     * which is `walk.handoverDelayMs` and not the summons' minutes: fifteen
     * asks became at most two (todo 765). Past it, said as what it may be — a
     * handover that leaves a quest flag rather than anything the pack lists
     * (Paradigm's Commander Markus *hands you the box (which you hide in a
     * safe place)*, `2026-09-07_21-49-00_festus.log`).
     */
    if (now - pack.sentAt < tuning().walk.handoverDelayMs) {
      this.phase = { ...phase, pack: packAgain(pack, now) };
      return;
    }
    this.fail(
      item,
      t('automation.collect.refusalHandoverUnlisted', {
        item: item.name,
        say: place.say,
        seconds: Math.round((now - pack.sentAt) / 1000)
      })
    );
  }

  /**
   * The session's clock, for the asking phase alone: a walk there tried again,
   * a listing asked again, and the wait given up, lapse on a quiet wire that
   * brings no state.
   */
  tick(state: CharacterState): void {
    if (this.phase.kind !== 'asking') return;
    if (this.phase.said || this.phase.setOffBy !== null) this.onCharacter(state);
  }

  /** A listing landed, answering `answering` — the handover's, if it is ours. */
  noteListing(answering: string | null): void {
    noteListing(this.phase.kind === 'asking' ? this.phase.pack : null, answering);
  }

  /** The errand ends here, nothing walked: said and traced. */
  private fail(item: Wanted, why: string): void {
    this.planner.takeBack();
    this.give();
    this.phase = { kind: 'idle' };
    this.refuse(item, why);
  }

  /** Stop taking, and fighting, what was only ever wanted for this errand. */
  private give(): void {
    for (const mob of this.fought) this.planner.stopFighting(mob);
    this.fought = [];
    if (this.phase.kind === 'idle') return;
    this.planner.stopTaking(this.phase.item.name);
  }

  /**
   * A planned source's fights are fought whatever the player's engage rules
   * say about them: the plan showed the fights and the player, or the planner
   * walking the character, chose to go (the user, 2026-10-03). A source the
   * errand found itself is fought by those rules.
   */
  private fightPlanned(item: Wanted, mobs: readonly (string | undefined)[]): void {
    if (item.from === undefined) return;
    const named = mobs.filter((mob): mob is string => mob !== undefined);
    for (const mob of named) this.planner.fightFor(mob);
    this.fought = named;
  }

  /** A plan's source the world database no longer has. */
  private refusePlanGone(item: Wanted): string {
    const why = t('automation.collect.plannedSourceGone');
    return this.refuse(item, t('automation.collect.refusalNoWayToGet', { item: item.name, why }));
  }

  private refuse(item: Wanted, why: string): string {
    this.events.notice?.(why);
    this.combat.giveBack(false);
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: wantedFor(item),
      acted: false,
      refused: why
    });
    return why;
  }
}
