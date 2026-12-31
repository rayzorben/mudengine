/**
 * A loop: the route a character walks round and round to gain experience.
 *
 * This is the thing MegaMUD players spend their evenings in, and the one
 * feature of it this client had no answer to. MegaMUD records a loop as a
 * **file of hand-recorded steps** — a room code and a direction per line,
 * captured by walking it once — because it has no reliable pathfinder to
 * re-derive them (docs/mega-paramud.md). We do: `WorldGraph.route` plans
 * between any two rooms and `Walker` walks one step at a time, verified.
 *
 * So a loop here is a **list of places**, not a list of steps: the client
 * routes to each in turn and starts again, and a corridor that changes, a
 * door that opens or a route the realm data improves is picked up for free.
 * Two consequences worth stating, because they are why this shape was chosen:
 *
 * - **A recorded loop goes stale silently.** MegaMUD's own release notes are
 *   a list of paths being repaired one room at a time. A waypoint loop cannot
 *   drift: the only thing written down is where to be, which is what the
 *   player actually meant.
 * - **Anybody can write one by hand.** A loop is four lines of YAML naming
 *   rooms, in the options file with everything else — no recorder, no binary,
 *   no per-step flags to learn.
 *
 * MegaMUD's per-step flags split two ways. Dark room, pick lock and disarm
 * trap are properties of a room or an edge the realm data already carries:
 * the route planner grades a door against the character (CLAUDE.md) and the
 * walker opens what it can, so a flag would be a second copy of the realm.
 * The rest say what the *player* wants at a stop, which no realm states, and
 * are keys on the stop (issue 11, 2026-12-12): `stash` (Stash Point), `rest`
 * (Rest Up Here / Don't Rest Here), `attack: false` (Don't Attack Here),
 * `stopBefore` (Stop Before Entering Room), `commands` sent on arrival, and on
 * the loop `avoid` (Avoid This Room). `readLoop` reads them with every
 * problem said by key, for the builder's YAML view; `asLoops` reads them
 * silently, the same reader.
 */

import { movementEffect } from './commands';
import { fileSlug } from './files';
import { loopProblem, UNREPORTED, type LoopProblem, type ProblemReport } from './loopProblems';
import { asRoomReference, asSpokenDirection, type RoomId, type RoomReference } from './world';
import type { AfflictionHold, NamedRoom } from './walk';
import { ratePerHour } from './tally';
import { asSupplyItems, supplyRecord, type SupplyItem } from './packConfig';

/** The longest a stop's `linger` may be, in seconds. */
export const LINGER_MAX_SECONDS = 600;

/**
 * MegaMUD's Rest Up Here (`full`: rest to the character's Rest To lines before
 * leaving the stop, `restUpTo`) and Don't Rest Here (`never`: no rest in this room whatever health says).
 */
export const REST_HERE = ['full', 'never'] as const;
export type RestHere = (typeof REST_HERE)[number];
export const isRestHere = (value: unknown): value is RestHere =>
  (REST_HERE as readonly unknown[]).includes(value);

/**
 * What a stash point hides: every item marked to stash (`true`), or only the
 * items it names. MegaMUD's Stash Point; the marks are the character's
 * `automation.stash` list and the supplies rows that say `stash`.
 */
export type StashAt = true | readonly string[];

/** One place a loop visits, named the way a person would say it. */
export interface LoopStop {
  /**
   * A room name as the realm data spells it, optionally with `map/room` to
   * settle an ambiguous one (`Newhaven, Arena` names one room; `Town Gates`
   * names thirteen).
   */
  room: string;
  /** Seconds to stay before moving on, for a lair that needs time to repopulate. */
  linger?: number;
  /**
   * Seconds this room takes to make monsters again — its own clock.
   *
   * **Opt-in, and absent on every loop written by hand.** A loop the player
   * drew is a list of places to walk in the order they wrote them, and nothing
   * here changes that; a stop stating this is one the client built from a
   * survey that knows the room's `Rooms.Delay` or its resident's `RegenTime`
   * (`huntLoop`, `src/shared/hunting.ts`).
   *
   * What it buys is the difference between the rate the Hunting card promises
   * and the rate the lap earns. The survey prices a filler lair on a slower
   * clock as though it is entered only on the laps it is standing —
   * `1,2,3,1,2,1,2,3` rather than room 3 every lap — and without a clock on
   * the stop the runner walked the detour every lap regardless (todo 15).
   *
   * Measured in **elapsed time, from the moment the stop was last left
   * cleared** (`dueStop`), never from a precomputed pattern: the pattern is
   * the survey's estimate and the runner's job is to hold to it against what
   * really happened — a fight that ran long, a retreat, a rest.
   */
  every?: number;
  /**
   * The lap stays here until a stop with a clock (`every`) is due, then walks
   * to that stop, out of a fight if one is running.
   *
   * For a room that makes monsters without a pause (the Newhaven Arena) beside
   * a lair on a clock (the cave bear's Small Cavern, two minutes): a fight
   * there never ends, so neither the dwell nor the fight hold can time the
   * visit. `staysAt` says where it stands: the runner walks one that does not
   * as an ordinary stop and says so.
   */
  stay?: true;
  /** Hide what is marked to stash here before walking on (MegaMUD's Stash Point). */
  stash?: StashAt;
  /** Rest to the Rest To lines before leaving, or never rest in this room. */
  rest?: RestHere;
  /** `false`: no fight is opened in this room; one the room starts is still fought (Don't Attack Here). */
  attack?: false;
  /** The lap halts in the room before this one and waits for Resume (Stop Before Entering Room). */
  stopBefore?: true;
  /**
   * Commands sent on arrival, before anything else at the stop. None moves the
   * character: a direction there would take it off the stop, so the reader
   * drops one (`commandMoves`) and the lap never sees it.
   */
  commands?: readonly string[];
}

/**
 * Whether the lap stays at `stop`: it says so, states no clock of its own (a
 * room on a clock is waited in for that clock), and some stop of the loop
 * states one, since nothing else would end the stay.
 */
export function staysAt(stop: LoopStop, stops: readonly LoopStop[]): boolean {
  return (
    stop.stay === true &&
    stop.every === undefined &&
    stops.some((other) => other.every !== undefined)
  );
}

export interface Loop {
  /** How the player names it: shown in the palette and on the card. */
  name: string;
  stops: LoopStop[];
  /**
   * Walk the stops in order and then back down the list, rather than jumping
   * from the last to the first. A corridor loop is a there-and-back; a ring
   * of rooms is not.
   */
  bounce?: boolean;
  /**
   * The way between these stops is the way this character prefers, and the
   * router follows it wherever it can.
   *
   * What *Save Route* on the loop builder writes (2026-09-05): a route
   * somebody drew by hand is a statement about how to get somewhere, not only
   * a list of places to visit, so every leg between its stops is planned once
   * and the corridors it runs along are priced at a fraction of an ordinary
   * step (`tuning.world.preferredStepCost`) for every route this character
   * plans afterwards — the palette's, the way home from a fight. Not a lap's
   * own leg, which is always the shortest way (`SessionManager.lapTraveller`).
   * A loop without it is only somewhere to walk round.
   */
  prefer?: boolean;
  /**
   * Which area of the realm this loop is in, for a list too long to read.
   *
   * Four hundred and twenty shipped loops in one column is a wall nobody
   * browses, and MegaMUD's own names already carry the answer: every one of
   * them is `Area: Room-map room`, and the 420 fall into 57 areas. So the
   * grouping is a **field**, derived once by `loopCategory` when the loop is
   * parsed, rather than a `split(':')` performed again in every list that
   * draws one — which is the same fact restated in as many places as there
   * are consumers, each free to disagree about what a name with two colons
   * means.
   *
   * Always present after `asLoops`; a loop whose name states no area gets
   * `UNCATEGORISED` rather than an absent field, because a group heading is
   * something every row needs and "no area" is an answer rather than a gap.
   * A file may state it outright to override the name's own prefix.
   */
  category?: string;
  /**
   * MegaMUD's path file this loop was built from (`DCCWLOOP.mp`), which its
   * `@path` names first and its `@loop` reads back. Absent on a loop the
   * player wrote, whose name stands in (todo 32).
   */
  pathFile?: string;
  /**
   * Rooms this loop's legs go round where another way exists, by the same
   * spelling as a stop (MegaMUD's Avoid This Room, kept on the loop rather
   * than the realm). Where no other way exists, the leg walks through.
   */
  avoid?: readonly string[];
  /**
   * Seconds after a clocked stop is due to reach it, for a loop of bosses
   * round a hunting ring (the user, 2026-12-18: Soul's lobsters, out to each
   * boss about two minutes after it is back). With it, a clocked stop is left
   * for as soon as the walk there would land this long after its clock, from
   * whichever stop the lap stands at, ahead of the stops with no clock; away
   * from those, a clocked stop due within `loop.clockedWaitSeconds` of the
   * arrival is walked to and waited at. Absent, the clocks work as `dueStop`
   * says and a stop is walked to in order once due; 0 is read as absent.
   */
  arriveAfter?: number;
  /**
   * Rooms this loop's legs walk straight through, by the same spelling as a
   * stop: nothing is fought, rested, looted or searched there, a monster that
   * swings is walked away from, and the lap goes on (the user, 2026-12-18: the
   * snake temple on Soul's way back to the reef, the one way in below level
   * 50). Auto-combat's move-only state, as in a timed passage.
   */
  passThrough?: readonly string[];
  /**
   * Experience an hour of fighting: on this loop's legs, a room whose every
   * monster pays less than this for the rounds it takes is walked past, as a
   * pass-through room is (the user, 2026-12-18: Soul's way out to his bosses,
   * where a forest spider costs more time than it pays against the lobsters'
   * 420k an hour). A monster whose pay is unknown is fought; one whose rounds
   * are unknown is priced as a one-round kill. The rest a fight costs is not
   * counted.
   */
  passBelow?: number;
  /**
   * Run the legs into and out of a stop with a clock (`every`): every room
   * between is walked through as a pass-through room is, whatever is in it,
   * and the stop at the end is fought at (the user, 2026-12-20: Soul's way out
   * to his bosses and back to the reef, "should be running instead of
   * walking there"). The legs between stops with no clock keep `passBelow`.
   */
  runToBosses?: boolean;
  /**
   * Walk to whichever stop with a regen (`every`) will be back soonest,
   * counting the walk there, instead of the next in the list; a stop with no
   * regen is not walked to (the user, 2026-12-20: Yang's coral
   * lobsters, shared with a script running the stock loop). A stop found empty
   * once its clock is up is looked at again soon: a lair refills on the first
   * entry after its delay, for whoever walks in first.
   */
  byRefill?: boolean;
  /**
   * What this loop needs in the pack, as the supplies list's rows: while it
   * runs they join the character's own (`withLoopSupplies`), and when it stops
   * they leave (the user, 2026-12-21: Soul's swamp boots and canoe were on his
   * profile list for the boss loop, and the black diamond loop went shopping
   * for the boots he had hidden).
   */
  supplies?: readonly SupplyItem[];
}

/** A stop's options beside its room and clock, as the builder holds them by room. */
export type StopOptions = Pick<LoopStop, 'rest' | 'stash' | 'attack' | 'stopBefore' | 'commands'>;

/** The keys a loop file may state; anything else is `unknownKey`. */
export const LOOP_KEYS = [
  'name',
  'category',
  'pathFile',
  'bounce',
  'prefer',
  'stops',
  'avoid',
  'arriveAfter',
  'passThrough',
  'passBelow',
  'runToBosses',
  'byRefill',
  'supplies'
] as const;
/** The keys a stop may state, in the order a file writes them. */
export const STOP_KEYS = [
  'room',
  'linger',
  'every',
  'stay',
  'rest',
  'stash',
  'attack',
  'stopBefore',
  'commands'
] as const;

// Both lists name every field, so a field added to the type and not the list fails here.
type Every<T, K> = Exclude<keyof T, K> extends never ? true : never;
const STOP_KEYS_COMPLETE: Every<LoopStop, (typeof STOP_KEYS)[number]> = true;
const LOOP_KEYS_COMPLETE: Every<Loop, (typeof LOOP_KEYS)[number]> = true;
void STOP_KEYS_COMPLETE;
void LOOP_KEYS_COMPLETE;

/**
 * The group a loop with no area in its name belongs to.
 *
 * A word rather than an empty string: this is drawn as a heading beside
 * `Newhaven` and `Volcano`, and a blank heading over a run of rows reads as a
 * rendering fault rather than as the answer it is. The player's own
 * hand-written loops are mostly these — `Sewer circuit` names no area — so it
 * is the one heading somebody is certain to see.
 */
export const UNCATEGORISED = 'Uncategorised';

/**
 * The area a loop's name states, or `UNCATEGORISED`.
 *
 * `Ancient Fortress: Alabaster Palace, North End-17 9670` is `Ancient
 * Fortress`. Split on the **first** colon only: a name with two of them has an
 * area and then a room whose own name contains one, and taking the last would
 * make the room the group.
 *
 * Pure, and the only place the convention is stated — the shipped catalogue,
 * a loop typed by hand and a loop chosen in the modal must all group the same
 * way or the modal's headings and the file's contents disagree.
 */
export function loopCategory(name: string): string {
  const colon = name.indexOf(':');
  if (colon < 0) return UNCATEGORISED;
  const area = name.slice(0, colon).trim();
  return area.length > 0 ? area : UNCATEGORISED;
}

/**
 * How much of a list to keep, for a caller that did not write it.
 *
 * Absent means *all of it*, which is what a file the player owns gets: a
 * loop somebody spent an evening recording must not lose its tail because
 * a number here was chosen for a different caller. A payload that crossed the
 * IPC boundary passes limits, because that one is parsed rather than trusted
 * and an unbounded list there is a window bug turning into a file on disk.
 */
export interface LoopLimits {
  loops: number;
  stops: number;
}

/**
 * Which of the three places a loop was found in.
 *
 * A loop is available to a character, to every character on one server, or to
 * everybody — and the scope is the *directory it sits in*, never a key inside
 * the file. That is what makes moving one between scopes a move, and what
 * stops a file having to agree with where it is.
 */
export type LoopScope = 'global' | 'server' | 'profile';

/**
 * The scopes, as a list, and the guard that reads against it.
 *
 * The runtime half of the closed union: a scope that reaches main over IPC is
 * checked against this rather than cast, because the value picks a *directory
 * to write into* and a wire-built path is a write somewhere nobody chose. Kept
 * beside the type so the two move together — the rule `GUARD_FIELDS` and
 * `AppConfig` already carry, and the failure it prevents is the same one: a
 * member in the type and not in the list typechecks, then refuses at runtime.
 */
export const LOOP_SCOPES: readonly LoopScope[] = ['global', 'server', 'profile'];

export function isLoopScope(value: unknown): value is LoopScope {
  return typeof value === 'string' && (LOOP_SCOPES as readonly string[]).includes(value);
}

/** A loop and where it came from, for a screen that has to say so. */
export interface ScopedLoop {
  loop: Loop;
  scope: LoopScope;
  /** The server or character it belongs to; absent for a global one. */
  owner?: string;
}

/**
 * One list from several, with the later ones winning by lower-cased name.
 *
 * The merge rule loops and servers share: a name is how this client addresses
 * both, so two entries called the same thing are one thing with two
 * definitions, and the later list decides. Order is kept — the first
 * appearance of a name keeps its position, so a list does not reshuffle
 * because a narrower scope overrode one of them. Here rather than beside
 * `mergeServers` because `config.ts` already imports this module, and the
 * other way round would be a cycle.
 */
export function mergeNamed<T extends { name: string }>(...lists: readonly (readonly T[])[]): T[] {
  const order: string[] = [];
  const byName = new Map<string, T>();
  for (const list of lists) {
    for (const entry of list) {
      const key = entry.name.toLowerCase();
      if (!byName.has(key)) order.push(key);
      byName.set(key, entry);
    }
  }
  return order.map((key) => byName.get(key)!);
}

/**
 * One list of loops from several, with the later ones winning by name.
 *
 * The palette starts a loop by name, `loopNamed` finds one by name,
 * `LoopRunner` reports one by name — and the narrower scope decides: a
 * character that writes its own `Sewer loop` means *that* one, exactly as its
 * `automation:` overlay replaces a global block rather than being merged into
 * it.
 */
export function mergeLoops(...lists: readonly (readonly Loop[])[]): Loop[] {
  return mergeNamed(...lists);
}

/**
 * A filename for a loop, from its name.
 *
 * The name inside the file stays exactly what the player wrote; this is only
 * how the file is found. Shared with servers and characters, which are
 * addressed the same way — see `fileSlug`.
 */
export function loopFileName(name: string, taken: ReadonlySet<string> = new Set()): string {
  return fileSlug(name, taken);
}

/** Parses the `automation.loops` block. Anything malformed is dropped, never guessed at. */
export function asLoops(value: unknown, limits?: LoopLimits): Loop[] {
  if (!Array.isArray(value)) return [];
  const loops: Loop[] = [];
  for (const entry of value) {
    if (limits && loops.length >= limits.loops) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const loop = loopFrom(entry as Record<string, unknown>, limits, UNREPORTED);
    if (loop !== null) loops.push(loop);
  }
  return loops;
}

/**
 * One loop file, with everything wrong with it said by key: the loop builder's
 * YAML view. The same reader as `asLoops`, so what the view accepts is what a
 * load accepts; only the reporting differs. Problems that need the realm (a
 * room shared by several) are main's `checkLoop`.
 */
export function readLoop(
  value: unknown,
  limits?: LoopLimits
): { loop: Loop | null; problems: LoopProblem[] } {
  const problems: LoopProblem[] = [];
  const report: ProblemReport = (problem) => problems.push(problem);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { loop: null, problems: [loopProblem([], 'notLoop')] };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(LOOP_KEYS as readonly string[]).includes(key))
      report(loopProblem([key], 'unknownKey', { key }));
  }
  const loop = loopFrom(record, limits, report);
  if (loop !== null) crossChecks(loop, report);
  return { loop, problems };
}

/** What one stop says about its neighbours, which no single stop can. */
function crossChecks(loop: Loop, report: ProblemReport): void {
  if (
    loop.stops.some((stop) => stop.stay) &&
    !loop.stops.some((stop) => stop.every !== undefined)
  ) {
    const at = loop.stops.findIndex((stop) => stop.stay);
    report(loopProblem(['stops', at, 'stay'], 'stayNoClock'));
  }
  const stopRooms = new Set(loop.stops.map((stop) => stop.room));
  (loop.avoid ?? []).forEach((room, at) => {
    if (stopRooms.has(room)) report(loopProblem(['avoid', at], 'avoidStop', { room }));
  });
  (loop.passThrough ?? []).forEach((room, at) => {
    if (stopRooms.has(room)) report(loopProblem(['passThrough', at], 'throughStop', { room }));
  });
  loop.stops.forEach((stop, at) => {
    if (at > 0 && loop.stops[at - 1]?.room === stop.room) {
      report(loopProblem(['stops', at, 'room'], 'sameRoom', { stop: at + 1 }));
    }
  });
}

function loopFrom(
  record: Record<string, unknown>,
  limits: LoopLimits | undefined,
  report: ProblemReport
): Loop | null {
  const name = typeof record['name'] === 'string' ? record['name'].trim() : '';
  if (name.length === 0) report(loopProblem(['name'], 'name'));
  if (!Array.isArray(record['stops']) || record['stops'].length === 0)
    report(loopProblem(['stops'], 'stops'));
  const stops = asStops(record['stops'], limits?.stops, report);
  /*
   * A loop with one stop is a camp: stand in the lair, fight what the
   * clock brings, rest, and dwell again, MegaMUD's advice for every
   * instant-regen lair, and what *Loop it* on a one-room spot means (todo
   * 108, 2026-09-13). The runner dwells, steps to the same stop and dwells
   * again without a command leaving.
   */
  if (name.length === 0 || stops.length < 1) return null;
  /*
   * The category is derived here rather than migrated into the files on
   * disk, so every loop gets its group the moment it is parsed. A file that
   * states `category:` outright wins, for the loop whose area is not in its name.
   */
  const stated = text(record, 'category', report);
  const pathFile = text(record, 'pathFile', report);
  const avoid = rooms(record, 'avoid', report);
  const passThrough = rooms(record, 'passThrough', report);
  const arriveAfter = count(record, 'arriveAfter', report);
  const passBelow = count(record, 'passBelow', report);
  const supplies = loopSupplies(record, report);
  return {
    name,
    stops,
    ...(flag(record, 'bounce', report) ? { bounce: true } : {}),
    ...(flag(record, 'prefer', report) ? { prefer: true } : {}),
    ...(flag(record, 'byRefill', report) ? { byRefill: true } : {}),
    category: stated.length > 0 ? stated : loopCategory(name),
    ...(pathFile.length > 0 ? { pathFile } : {}),
    ...(avoid.length > 0 ? { avoid } : {}),
    ...(arriveAfter === undefined ? {} : { arriveAfter }),
    ...(passThrough.length > 0 ? { passThrough } : {}),
    ...(passBelow === undefined ? {} : { passBelow }),
    ...(flag(record, 'runToBosses', report) ? { runToBosses: true } : {}),
    ...(supplies.length > 0 ? { supplies } : {})
  };
}

/** A loop's supplies rows, read as the supplies list reads its own (`asSupplyItems`). */
function loopSupplies(record: Record<string, unknown>, report: ProblemReport): SupplyItem[] {
  const value = record['supplies'];
  if (value === undefined) return [];
  const rows = asSupplyItems(value);
  if (rows === null) report(loopProblem(['supplies'], 'supplies'));
  return rows ?? [];
}

/**
 * A count in a loop file (seconds, exp): well formed when absent or a number
 * from 0 to `ceiling`; read only above 0, rounded and capped, since 0 is off.
 */
function countIn(
  value: unknown,
  ceiling = Infinity
): { wellFormed: boolean; read: number | undefined } {
  if (value === undefined) return { wellFormed: true, read: undefined };
  const number = typeof value === 'number' && Number.isFinite(value) ? value : null;
  return {
    wellFormed: number !== null && number >= 0 && number <= ceiling,
    read: number !== null && number > 0 ? Math.min(ceiling, Math.round(number)) : undefined
  };
}

/** A loop-wide count (`arriveAfter`, `passBelow`), reported by its own key where malformed. */
function count(
  record: Record<string, unknown>,
  key: 'arriveAfter' | 'passBelow',
  report: ProblemReport
): number | undefined {
  const { wellFormed, read } = countIn(record[key]);
  if (!wellFormed) report(loopProblem([key], key));
  return read;
}

function flag(record: Record<string, unknown>, key: string, report: ProblemReport): boolean {
  const value = record[key];
  if (value !== undefined && typeof value !== 'boolean')
    report(loopProblem([key], 'boolean', { key }));
  return value === true;
}

function text(record: Record<string, unknown>, key: string, report: ProblemReport): string {
  const value = record[key];
  if (value !== undefined && typeof value !== 'string') report(loopProblem([key], 'text', { key }));
  return typeof value === 'string' ? value.trim() : '';
}

/** A loop's list of rooms (`avoid`, `passThrough`), each by a stop's spelling. */
function rooms(
  record: Record<string, unknown>,
  key: 'avoid' | 'passThrough',
  report: ProblemReport
): string[] {
  const value = record[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    report(loopProblem([key], key));
    return [];
  }
  const found: string[] = [];
  value.forEach((entry, at) => {
    const room = typeof entry === 'string' ? entry.trim() : '';
    if (room.length === 0) report(loopProblem([key, at], key));
    else found.push(room);
  });
  return found;
}

/**
 * The running lap with another loop's stops, where both are on the same rooms
 * and both rings or both bounces, whatever their clocks and whatever order the
 * other lists its rooms in; null where they are not. Each room takes the other
 * loop's stop for that room, and the lap keeps its own order, so its index and
 * the rooms it was started on still point into it. The survey starts a ring
 * from the room nearest the character (`orderRing`), so the same ring planned
 * from another of its rooms comes listed from there (2026-10-06, run 15).
 */
export function retimed(running: Loop, loop: Loop): Loop | null {
  if ((running.bounce ?? false) !== (loop.bounce ?? false)) return null;
  if (running.stops.length !== loop.stops.length) return null;
  const rooms = (each: Loop): string[] => each.stops.map((stop) => stop.room).sort();
  const theirs = rooms(loop);
  if (!rooms(running).every((room, at) => room === theirs[at])) return null;
  const byRoom = new Map(loop.stops.map((stop) => [stop.room, stop]));
  return { ...running, stops: running.stops.map((stop) => byRoom.get(stop.room) ?? stop) };
}

/**
 * Whether two lists of loops say the same thing.
 *
 * One consumer, and it is worth naming because the obvious guess is wrong:
 * `ConfigStore.setExtras`, which uses it as a **change detector**. The loop
 * and server stores watch their own trees, so a loop file appearing has to
 * reach every character the way an edit to the options file does — and a store
 * merely *settling* at startup must not republish the configuration twice.
 * This decides which of the two just happened.
 *
 * It is not on the profile-overlay path. A character's own loops are laid over
 * the base by `ProfileStore`, which never calls this.
 */
export function sameLoops(a: readonly Loop[], b: readonly Loop[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((loop, index) => {
    const other = b[index];
    return !!other && sameLoop(loop, other);
  });
}

/**
 * Whether two loops say the same thing: `sameLoops`' test for one pair, and
 * `writeLoops`' for a file that already holds the loop a save lists.
 */
export function sameLoop(loop: Loop, other: Loop): boolean {
  if (loop.name !== other.name) return false;
  if ((loop.bounce ?? false) !== (other.bounce ?? false)) return false;
  // Preferring is a routing fact about the whole realm, so a file that
  // gains or loses it has to republish for the reason `category` does.
  if ((loop.prefer ?? false) !== (other.prefer ?? false)) return false;
  /*
   * `category` **is** compared, even though `loopNode` deliberately never
   * writes it.
   *
   * Not comparing it looks safe — it is derived from the name, so two loops
   * with the same name usually agree about it and the check reads as a
   * tautology. It stops being one the moment a file states `category:`
   * outright, which the field's own documentation permits for the loop whose
   * area is not in its name. Editing that key would then be a change this
   * function reported as no change at all: the store would not recompose, the
   * configuration would not republish, and the Loops modal would go on
   * grouping the loop under its old area until something unrelated forced a
   * reload. A hot-reloaded file that does not hot-reload is the failure here,
   * arriving through the one field that was assumed not to matter.
   *
   * Both operands always come through `asLoops` — every `LoopStore` path
   * does — so this is never `string` against `undefined`, and the ordinary
   * derived case still compares equal rather than republishing on every poll.
   *
   * Writing it back is the separate question and the answer is still no: a
   * value the client derived, appearing in a file the user owns, is one they
   * would then have to keep in step with a name they are free to edit.
   */
  if (loop.category !== other.category) return false;
  if (loop.pathFile !== other.pathFile) return false;
  if ((loop.avoid ?? []).join('\n') !== (other.avoid ?? []).join('\n')) return false;
  if (loop.arriveAfter !== other.arriveAfter) return false;
  if ((loop.passThrough ?? []).join('\n') !== (other.passThrough ?? []).join('\n')) return false;
  if (loop.passBelow !== other.passBelow) return false;
  if (loop.runToBosses !== other.runToBosses) return false;
  if ((loop.byRefill ?? false) !== (other.byRefill ?? false)) return false;
  if (JSON.stringify(loop.supplies ?? []) !== JSON.stringify(other.supplies ?? [])) return false;
  if (loop.stops.length !== other.stops.length) return false;
  // Every key a stop states, through the record a file is written from, so a
  // new key is compared the moment it is written (`writeLoops` skips a file
  // this calls the same, and an edit to an uncompared key was never saved).
  return loop.stops.every((stop, at) => {
    const twin = other.stops[at];
    return !!twin && JSON.stringify(stopRecord(stop)) === JSON.stringify(stopRecord(twin));
  });
}

/**
 * One loop as a file states it, for both writers: main's (which quotes each
 * room through `room`) and the builder's YAML view. A stop with nothing but its
 * room is the bare name, as the template and anybody typing one writes it.
 * `category` is never written: it is derived from the name, and a value the
 * client derived does not belong in a file the user owns.
 */
export function loopRecord<R = string>(
  loop: Loop,
  room: (text: string) => R | string = (value) => value
): Record<string, unknown> {
  return {
    name: loop.name,
    ...(loop.bounce === true ? { bounce: true } : {}),
    ...(loop.prefer === true ? { prefer: true } : {}),
    ...(loop.pathFile === undefined ? {} : { pathFile: loop.pathFile }),
    stops: loop.stops.map((stop) => {
      const record = stopRecord(stop);
      return typeof record === 'string' ? room(record) : { ...record, room: room(stop.room) };
    }),
    ...(loop.avoid === undefined || loop.avoid.length === 0 ? {} : { avoid: loop.avoid.map(room) }),
    ...(loop.arriveAfter === undefined ? {} : { arriveAfter: loop.arriveAfter }),
    ...(loop.passThrough === undefined || loop.passThrough.length === 0
      ? {}
      : { passThrough: loop.passThrough.map(room) }),
    ...(loop.passBelow === undefined ? {} : { passBelow: loop.passBelow }),
    ...(loop.runToBosses === true ? { runToBosses: true } : {}),
    ...(loop.byRefill === true ? { byRefill: true } : {}),
    ...(loop.supplies === undefined || loop.supplies.length === 0
      ? {}
      : { supplies: loop.supplies.map(supplyRecord) })
  };
}

/**
 * The keys a writer sets when present and removes when absent, so an option
 * turned off leaves the file: every loop key but the name and stops, which
 * are always written, and the category, which never is.
 */
export const LOOP_OPTIONAL_KEYS = LOOP_KEYS.filter(
  (key) => key !== 'name' && key !== 'stops' && key !== 'category'
);

function stopRecord(stop: LoopStop): string | Record<string, unknown> {
  const options: Record<string, unknown> = {};
  for (const key of STOP_KEYS) {
    if (key === 'room') continue;
    const value = stop[key];
    // A zero linger or clock is the same as none, as the reader takes it.
    if (value === undefined || value === 0) continue;
    options[key] = Array.isArray(value) ? [...value] : value;
  }
  return Object.keys(options).length === 0 ? stop.room : { room: stop.room, ...options };
}

function asStops(value: unknown, limit: number | undefined, report: ProblemReport): LoopStop[] {
  if (!Array.isArray(value)) return [];
  const stops: LoopStop[] = [];
  value.forEach((entry, at) => {
    if (limit !== undefined && stops.length >= limit) return;
    const stop = stopFrom(entry, at, report);
    if (stop !== null) stops.push(stop);
  });
  return stops;
}

function stopFrom(entry: unknown, at: number, report: ProblemReport): LoopStop | null {
  const here = (key?: string | number, more?: number): (string | number)[] => [
    'stops',
    at,
    ...(key === undefined ? [] : [key]),
    ...(more === undefined ? [] : [more])
  ];
  // `- Newhaven, Arena` is the ordinary case and needs no key.
  if (typeof entry === 'string') {
    const room = entry.trim();
    if (room.length === 0) report(loopProblem(here(), 'room'));
    return room.length > 0 ? { room } : null;
  }
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    report(loopProblem(here(), 'stopShape'));
    return null;
  }
  const record = entry as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(STOP_KEYS as readonly string[]).includes(key))
      report(loopProblem(here(key), 'unknownKey', { key }));
  }
  const room = typeof record['room'] === 'string' ? record['room'].trim() : '';
  if (room.length === 0) {
    report(loopProblem(here('room'), 'room'));
    return null;
  }
  const { linger, every, stay, rest, stash, attack, stopBefore, commands } = record;
  const seconds = (key: string, value: unknown, ceiling: number): number | undefined => {
    const { wellFormed, read } = countIn(value, ceiling);
    if (!wellFormed) {
      report(
        key === 'linger'
          ? loopProblem(here(key), 'linger', { max: ceiling })
          : loopProblem(here(key), 'every')
      );
    }
    return read;
  };
  const lingerSeconds = seconds('linger', linger, LINGER_MAX_SECONDS);
  /*
   * No useful ceiling on `every`: a clock is a fact about the room and the
   * realm states some in hours (a boss's `RegenTime`). A stop nobody reaches
   * within its clock is simply one the lap walks whenever nothing else is due.
   */
  const everySeconds = seconds('every', every, Number.MAX_SAFE_INTEGER);
  if (stay !== undefined && typeof stay !== 'boolean') report(loopProblem(here('stay'), 'stay'));
  if (rest !== undefined && !isRestHere(rest)) report(loopProblem(here('rest'), 'rest'));
  // A true-only key stated off, or attack stated on, restates what every room does.
  if (attack === true) report(loopProblem(here('attack'), 'restatesDefault', { key: 'attack' }));
  else if (attack !== undefined && attack !== false) report(loopProblem(here('attack'), 'attack'));
  for (const [key, value] of [
    ['stopBefore', stopBefore],
    ['stay', stay],
    ['stash', stash]
  ] as const) {
    if (value === false) report(loopProblem(here(key), 'restatesDefault', { key }));
  }
  if (stopBefore !== undefined && typeof stopBefore !== 'boolean') {
    report(loopProblem(here('stopBefore'), 'stopBefore'));
  }
  const stashAt = stashOf(stash, (more, code) => report(loopProblem(here('stash', more), code)));
  const sent = commandsOf(commands, (more, code, command) =>
    report(loopProblem(here('commands', more), code, command === undefined ? {} : { command }))
  );
  return {
    room,
    ...(lingerSeconds === undefined ? {} : { linger: lingerSeconds }),
    ...(everySeconds === undefined ? {} : { every: everySeconds }),
    ...(stay === true ? { stay: true as const } : {}),
    ...(isRestHere(rest) ? { rest } : {}),
    ...(stashAt === null ? {} : { stash: stashAt }),
    ...(attack === false ? { attack: false as const } : {}),
    ...(stopBefore === true ? { stopBefore: true as const } : {}),
    ...(sent.length > 0 ? { commands: sent } : {})
  };
}

function stashOf(
  value: unknown,
  report: (at: number | undefined, code: 'stash' | 'stashEmpty') => void
): StashAt | null {
  if (value === undefined || value === false) return null;
  if (value === true) return true;
  if (!Array.isArray(value)) {
    report(undefined, 'stash');
    return null;
  }
  const items: string[] = [];
  value.forEach((entry, at) => {
    const item = typeof entry === 'string' ? entry.trim() : '';
    if (item.length === 0) report(at, 'stash');
    else items.push(item);
  });
  if (items.length === 0) report(undefined, 'stashEmpty');
  return items.length > 0 ? items : null;
}

/** Whether a stop's arrival command would walk the character off: such a command is refused. */
export function takesOff(command: string): boolean {
  const effect = movementEffect(command);
  return effect === 'moves' || effect === 'teleports' || asSpokenDirection(command) !== null;
}

function commandsOf(
  value: unknown,
  report: (at: number | undefined, code: 'commands' | 'commandMoves', command?: string) => void
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    report(undefined, 'commands');
    return [];
  }
  const sent: string[] = [];
  value.forEach((entry, at) => {
    const command = typeof entry === 'string' ? entry.trim() : '';
    if (command.length === 0) report(at, 'commands');
    // A command that moves or teleports would take the character off the stop.
    else if (takesOff(command)) {
      report(at, 'commandMoves', command);
    } else sent.push(command);
  });
  return sent;
}

/**
 * `Newhaven, Arena` or `Town Gates 1/2150` — the room, and the coordinates
 * that settle which one when the name is shared.
 */
export function splitStop(stop: LoopStop): {
  name: string;
  at: { map: number; room: number } | null;
} {
  const match = /^(.*?)\s+(\d{1,3})\/(\d{1,6})$/.exec(stop.room);
  if (!match) return { name: stop.room, at: null };
  return {
    name: (match[1] ?? '').trim(),
    at: { map: Number(match[2]), room: Number(match[3]) }
  };
}

/** What a stop's room name or address picks out: one room, several, or none. */
export type RoomMatch =
  | { kind: 'one'; at: RoomReference }
  | { kind: 'several'; rooms: RoomReference[] }
  | { kind: 'none' };

/**
 * The room a stop names: its `map/room` when it has one, otherwise every room
 * the world database calls `name`. Thirteen rooms are called Town Gates, so
 * several are kept, never one picked.
 */
export function matchStop(
  stop: { name: string; at: RoomReference | null },
  named: (name: string) => readonly RoomReference[]
): RoomMatch {
  if (stop.at !== null) return { kind: 'one', at: stop.at };
  const rooms = named(stop.name).map(({ map, room }) => ({ map, room }));
  const [only] = rooms;
  if (only === undefined) return { kind: 'none' };
  return rooms.length === 1 ? { kind: 'one', at: only } : { kind: 'several', rooms };
}

/** A room asked for the way a stop is written (`Name`, `Name map/room`), or a bare `map/room`. */
export function readStop(request: string): { name: string; at: RoomReference | null } {
  const at = asRoomReference(request);
  return at === null ? splitStop({ room: request.trim() }) : { name: request.trim(), at };
}

/** What a spoken loop name or start room picks out: one loop, several, or none. */
export type LoopMatch =
  { kind: 'one'; loop: Loop } | { kind: 'several'; loops: Loop[] } | { kind: 'none' };

/**
 * The loop somebody means by `request`, as `@loop` names one (todo 16).
 *
 * MegaMUD's path file first (todo 32): `DCCWLOOP.mp` or `dccwloop`, case
 * ignored, the first field of a `@path` answer sent back unchanged. Then a
 * `map/room` picks the loop whose first stop is that room. Otherwise the
 * first of three readings that finds anything decides: the exact name; the
 * name with case ignored and its area optional (`Overgrown Forest Trail` for
 * `Blackwood Forest: Overgrown Forest Trail`); then every word of the request
 * among the name's words. Several at that reading are kept, never one picked.
 * Whole words, unlike a room search's loose match (`nameMatch.ts`): this moves a character on
 * somebody else's word, and `rat` must not pick a `Pirate` loop.
 */
export function matchLoop(loops: readonly Loop[], request: string): LoopMatch {
  const file = pathFileWord(request);
  const byFile = matched(loops.filter((loop) => pathFileWord(loop.pathFile ?? '') === file));
  if (file.length > 0 && byFile.kind !== 'none') return byFile;
  const at = asRoomReference(request);
  if (at !== null) {
    return matched(
      loops.filter((loop) => {
        const first = loop.stops[0];
        const start = first === undefined ? null : splitStop(first).at;
        return start !== null && start.map === at.map && start.room === at.room;
      })
    );
  }
  const exact = loops.find((loop) => loop.name === request);
  if (exact !== undefined) return { kind: 'one', loop: exact };
  const said = spoken(request);
  if (said.length === 0) return { kind: 'none' };
  const named = matched(
    loops.filter((loop) => {
      const colon = loop.name.indexOf(':');
      return (
        spoken(loop.name) === said || (colon >= 0 && spoken(loop.name.slice(colon + 1)) === said)
      );
    })
  );
  if (named.kind !== 'none') return named;
  const wanted = said.split(' ');
  return matched(
    loops.filter((loop) => {
      const words = new Set(spoken(loop.name).split(' '));
      return wanted.every((word) => words.has(word));
    })
  );
}

/**
 * `matchLoop` over several lists in order, the first that matches anything
 * deciding (todo 32): a character's own loops, then the lap it is on, then the
 * shelf. A name the first list answers is never shadowed by a later one.
 */
export function matchLoopIn(pools: readonly (readonly Loop[])[], request: string): LoopMatch {
  for (const loops of pools) {
    const match = matchLoop(loops, request);
    if (match.kind !== 'none') return match;
  }
  return { kind: 'none' };
}

/** A path file as compared: lower case, without `.mp`; empty for a request with a space. */
function pathFileWord(name: string): string {
  const word = name.trim().toLowerCase();
  return /\s/.test(word) ? '' : word.replace(/\.mp$/, '');
}

/** A name's words in lower case, punctuation dropped, one space between. */
function spoken(name: string): string {
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .join(' ');
}

function matched(loops: Loop[]): LoopMatch {
  const [only] = loops;
  if (only === undefined) return { kind: 'none' };
  return loops.length === 1 ? { kind: 'one', loop: only } : { kind: 'several', loops };
}

/** Where the loop goes after `index`, honouring `bounce`. */
export function nextStop(
  loop: Loop,
  index: number,
  forward: boolean
): { index: number; forward: boolean } {
  const last = loop.stops.length - 1;
  if (!loop.bounce) return { index: (index + 1) % loop.stops.length, forward: true };
  if (forward) {
    return index >= last
      ? { index: last - 1, forward: false }
      : { index: index + 1, forward: true };
  }
  return index <= 0 ? { index: 1, forward: true } : { index: index - 1, forward: false };
}

/**
 * One lap's legs as stop indexes, in the order walked (`nextStop`): round the
 * list or there and back, until the first stop is come back to. None for a
 * loop of one stop.
 */
export function lapLegs(loop: Loop): Array<[from: number, to: number]> {
  const count = loop.stops.length;
  const legs: Array<[number, number]> = [];
  if (count < 2) return legs;
  let at = { index: 0, forward: true };
  do {
    const next = nextStop(loop, at.index, at.forward);
    legs.push([at.index, next.index]);
    at = next;
  } while (at.index !== 0 && legs.length < count * 2);
  return legs;
}

/**
 * The next stop to walk to, given what each one's clock says.
 *
 * `nextStop` answers *where does the list go next*; this answers *which stop
 * is worth walking to*, and it is the whole of todo 15. A lair with a slower
 * clock than the ring around it is standing on only some of the laps, and the
 * Hunting card already prices it that way — `1,2,3,1,2,1,2,3` rather than
 * room 3 every lap. Walking the detour every lap regardless earns the detour's
 * cost and nothing else, so the rate the card promised is not the rate the lap
 * earns.
 *
 * **On elapsed time, never on a pattern.** The survey's `1,2,3,1,2` is an
 * estimate made before anything happened; a fight that ran long, a retreat or
 * a rest moves every clock it predicted. `cleared` is when each stop was last
 * *left cleared* — the runner's own record — and this compares it against now.
 *
 * Three rules, in order:
 *
 * 1. **The first stop in walking order whose clock has come round**, starting
 *    after the one the character is standing at. Walking order is `nextStop`'s
 *    own, so a bounce loop still bounces and the shape of the lap is kept.
 *    A stop with no clock is always due, which is why a loop written by hand
 *    walks exactly as it always did: every stop is due, so the first candidate
 *    is the ordinary next one.
 * 2. **A stop the client has never cleared is due**, rather than guessed at.
 *    Unknown is never the reassuring answer, and the guess here would be
 *    *don't go*.
 * 3. **Otherwise the one that comes round soonest.** Nothing being due is the
 *    ordinary case on a short ring, and the answer is not to stand still (the
 *    dwell at the stop already absorbs arriving early) nor to walk the next
 *    stop in the list, which is exactly the detour being avoided.
 *
 * `lapped` is true when the walking order wrapped on the way to the chosen
 * stop — the lap counter's own question, answered here because a skipped stop
 * must not count as a visit and the scan is the only thing that knows which
 * stops were passed over.
 *
 * With `timing` (a loop stating `arriveAfter`), a clocked stop is due once the
 * walk there would land `afterMs` past its clock, and the first such stop in
 * walking order comes before any stop with no clock: the lap leaves its ring
 * for the boss. Standing at a clocked stop, `slackMs` more is allowed, so the
 * next boss along is walked to and waited at rather than gone home from.
 */
export function dueStop(
  loop: Loop,
  index: number,
  forward: boolean,
  cleared: ReadonlyMap<string, number>,
  now: number,
  /** Leaving a `stay`: only a stop with a clock is walked to, since the stay ended for one. */
  clockedOnly = false,
  timing: StopTiming | null = null
): { index: number; forward: boolean; lapped: boolean } {
  const readiest =
    timing !== null && loop.byRefill === true
      ? readiestStop(loop, index, cleared, now, timing)
      : null;
  if (readiest !== null) return readiest;
  if (timing !== null) {
    const ahead = clockedAhead(loop, index, forward, cleared, now, timing);
    if (ahead !== null) return ahead;
  }
  let at = { index, forward };
  let lapped = false;
  let soonest: { index: number; forward: boolean; lapped: boolean; due: number } | null = null;
  for (let step = 0; step < loop.stops.length; step += 1) {
    const was = at.index;
    const next = nextStop(loop, at.index, at.forward);
    // The lap counter's own test, made once per step of the scan rather than
    // once on the stop that happens to be chosen.
    if ((loop.bounce && was === loop.stops.length - 1) || (!loop.bounce && next.index === 0)) {
      lapped = true;
    }
    at = next;
    const stop = loop.stops[at.index];
    if (stop === undefined) continue;
    if (stop.every === undefined) {
      if (clockedOnly) continue;
      return { ...at, lapped };
    }
    const last = cleared.get(stop.room);
    // Under `timing` a clocked stop that is due was taken above.
    if (last === undefined && timing === null) return { ...at, lapped };
    const due = (last ?? now) + stop.every * 1000;
    if (due <= now && timing === null) return { ...at, lapped };
    if (soonest === null || due < soonest.due) soonest = { ...at, lapped, due };
  }
  if (soonest !== null)
    return { index: soonest.index, forward: soonest.forward, lapped: soonest.lapped };
  // A loop with no stops at all: there is nowhere to go and the caller's own
  // `reasonStopMissing` is what says so. Every other shape has answered above.
  return { index, forward, lapped: false };
}

/**
 * `Loop.byRefill`'s choice: of the stops with a regen, other than the one stood
 * at, the one whose monster is back soonest once the walk is counted (the later
 * of its clock and the arrival), the shorter walk between two alike. A stop
 * with no planned walk (a wall, an avoided room) comes after every planned one;
 * a stop with no regen is never chosen. Null where no stop has a regen, so the
 * list's own order answers. The lap count is `RefillLaps`', since a choice
 * made by clock passes no point that marks a round.
 */
function readiestStop(
  loop: Loop,
  index: number,
  cleared: ReadonlyMap<string, number>,
  now: number,
  timing: StopTiming
): { index: number; forward: boolean; lapped: boolean } | null {
  let best: Readiness | null = null;
  for (const [at, stop] of loop.stops.entries()) {
    const back = arrivalDue(stop, cleared, timing.afterMs);
    if (back === null || (at === index && loop.stops.length > 1)) continue;
    const lead = timing.lead(at);
    const walk = lead ?? 0;
    const candidate = {
      index: at,
      planned: lead !== null,
      ready: Math.max(back, now + walk),
      walk
    };
    if (best === null || readier(candidate, best)) best = candidate;
  }
  return best === null ? null : { index: best.index, forward: true, lapped: false };
}

interface Readiness {
  index: number;
  planned: boolean;
  ready: number;
  walk: number;
}

function readier(a: Readiness, b: Readiness): boolean {
  if (a.planned !== b.planned) return a.planned;
  return a.ready < b.ready || (a.ready === b.ready && a.walk < b.walk);
}

/** How a loop with `arriveAfter` or `byRefill` times its clocked stops (`dueStop`). */
export interface StopTiming {
  /** `Loop.arriveAfter`, in milliseconds. */
  afterMs: number;
  /** How long the walk from here to the stop at `index` takes, ms; null where unknown, taken as none. */
  lead(index: number): number | null;
  /** How far ahead of its time a clocked stop is walked to from another clocked stop, ms. */
  slackMs: number;
}

/** When the lap should be at a clocked stop: `afterMs` past its clock; a stop never cleared is due now. */
export function arrivalDue(
  stop: LoopStop,
  cleared: ReadonlyMap<string, number>,
  afterMs: number
): number | null {
  if (stop.every === undefined) return null;
  const last = cleared.get(stop.room);
  return last === undefined ? 0 : last + stop.every * 1000 + afterMs;
}

/** The first clocked stop in walking order whose walk should start now, or null (`dueStop` under `timing`). */
function clockedAhead(
  loop: Loop,
  index: number,
  forward: boolean,
  cleared: ReadonlyMap<string, number>,
  now: number,
  timing: StopTiming
): { index: number; forward: boolean; lapped: boolean } | null {
  const slack = loop.stops[index]?.every === undefined ? 0 : timing.slackMs;
  let at = { index, forward };
  let lapped = false;
  for (let step = 0; step < loop.stops.length; step += 1) {
    const was = at.index;
    const next = nextStop(loop, at.index, at.forward);
    if ((loop.bounce && was === loop.stops.length - 1) || (!loop.bounce && next.index === 0)) {
      lapped = true;
    }
    at = next;
    const stop = loop.stops[at.index];
    if (stop === undefined || at.index === index) continue;
    const arrive = arrivalDue(stop, cleared, timing.afterMs);
    if (arrive === null) continue;
    if (arrive - (timing.lead(at.index) ?? 0) <= now + slack) return { ...at, lapped };
  }
  return null;
}

/**
 * The stop whose clock comes round first and when, in the clock `cleared` is
 * kept in: what ends a `stay`. A stop never cleared is due already (0), as in
 * `dueStop`. Null where no stop states a clock.
 */
export function nextDue(
  loop: Loop,
  cleared: ReadonlyMap<string, number>
): { at: number; stop: LoopStop } | null {
  let soonest: { at: number; stop: LoopStop } | null = null;
  for (const stop of loop.stops) {
    if (stop.every === undefined) continue;
    const last = cleared.get(stop.room);
    const at = last === undefined ? 0 : last + stop.every * 1000;
    if (soonest === null || at < soonest.at) soonest = { at, stop };
  }
  return soonest;
}

/**
 * A lap standing still on a clock (`LoopStop.stay`): in the stay's room until
 * `stop` is due (`stay`), or in `stop`'s own room, reached before its monster
 * is back (`regen`). `until` is epoch ms.
 */
export interface LoopWait {
  kind: 'stay' | 'regen';
  until: number;
  /** The stop waited for, as the loop names it. */
  stop: string;
}

/*
 * What a running loop reports. Here rather than beside the runner because the
 * renderer draws it and `src/shared/` is the one place all three processes may
 * import from.
 *
 * **There is no `paused`** (2026-09-11). There was, and beside `stopped` it
 * was a distinction the player had to hold and the client could not keep: a
 * lap the person paused and a lap that gave up on three stops in a row were
 * drawn with different words, offered different controls, and both left the
 * character standing in a corridor. Both are now `stopped`, which keeps the
 * loop and its place — `resume` plans afresh from wherever the character
 * actually is, which is what the old `resume` did for a pause anyway. A stop
 * is a pause that may or may not be permanent. See `src/shared/movement.ts`.
 */
export type LoopStatus = 'idle' | 'running' | 'stopped';

/**
 * Who walked a stopped lap on. Play, pressed or asked for with an `@`, starts
 * the Combat Stats card again. The party wait walking the lap on leaves it
 * running: a leader resting for its party resumed every few minutes and reset
 * the card each time (Rayzor, 2026-10-28). An errand walking its lap on after
 * a trip (`CashRun`) is not the player either, and does not walk on from a
 * party wait (Rayzor, 2026-10-29). Nor is a lap that gave up on a refused leg,
 * tried again by the client (`LoopRetry`).
 */
export type ResumedBy = 'player' | 'party' | 'errand' | 'retry';

/**
 * Why a running loop is standing still, when it is. `fight` is the point of
 * the loop, `health` is the hold `automation.health.restBelow` asked for,
 * and `retreated` is the beat after running away — the character is one room
 * from what it ran from, so the lap waits for the fight to be over and the
 * health back before planning a leg that may lead straight back in. `errand`
 * is the supplies trip: the pack fell below a minimum and the character is
 * walking to a shop and back, after which the lap plans on from wherever the
 * shop is. `offline` is a connection that was lost under the lap: the
 * character is still standing wherever the socket went, and the lap waits to
 * be back in the realm and placed before planning on from there. Null is a
 * loop that is walking or dwelling as planned.
 */
export type LoopHold =
  | 'fight'
  | 'health'
  /** Mana under `restBelowMana`, until `restToMana` (todo 825). */
  | 'mana'
  | 'retreated'
  | 'errand'
  | 'offline'
  /**
   * A `rest` this client asked for, whose answer has not come back.
   *
   * The lap waits a beat rather than stepping into it. A rest and the next leg
   * decided in the same tick were both right at the moment each was made, and
   * the step undid the rest a millisecond later — seven times out of seven on
   * the run that found it (todo 14). Bounded by the window itself, so it cannot
   * deadlock: see `Recovery.restInFlight`.
   */
  | 'resting'
  /** Waiting out a stated affliction before the next leg — see `afflictionHolding` in `walk.ts`. */
  | AfflictionHold
  /** A leg blocked only by what the stats, inventory or statline have not said yet (`SheetWait`). */
  | 'unread'
  | null;

/** A lap waiting for the character to be fit to walk on, drawn as resting. */
export function loopIsResting(hold: LoopHold): boolean {
  return hold === 'health' || hold === 'mana' || hold === 'resting';
}

/**
 * What a held lap waits for: a pool, with the share it goes on at, the moment
 * after a run (`settle`), or a player's PvP window (`player`).
 */
export type LoopNeed =
  { readonly why: 'health' | 'mana'; readonly to: number } | { readonly why: 'settle' | 'player' };

export interface LoopProgress {
  status: LoopStatus;
  /** Which loop, as the player named it. */
  name: string | null;
  /** Which stop it is heading for, one-based, and how many there are. */
  stop: number;
  stops: number;
  /** The stop's room as the loop names it, without the `1/2152` suffix. */
  stopName: string | null;
  /**
   * The stops this lap has yet to reach, in the order it will reach them,
   * resolved to rooms — the one being walked to first.
   *
   * A loop is a list of *places*, so this is what the map marks for it: the
   * places still owed this lap, with the ones already walked through gone.
   * Deliberately **not** the rooms of the legs between them, which is what a
   * line across the whole lap would need: a leg is planned when it is walked
   * (that is the whole reason a loop here is places rather than recorded
   * steps), so a lap drawn ahead of time would be a route the runner is under
   * no obligation to take — and after a fight, routinely is not. The leg
   * actually being walked is a walk like any other and draws itself through
   * `WalkProgress.path`.
   *
   * Only the stops the client could place, so this is **not** a count of what
   * the lap owes — `stop` and `stops` are, and they are unaffected. A stop
   * named ambiguously or not at all has no room to mark and simply drops out
   * of the drawing; `routeTo` resolves it again and reports the real refusal
   * when the lap gets there.
   */
  remainingStops: RoomId[];
  /**
   * Every stop of the lap, **named**, in order, as the loop writes them, each
   * with the room the client placed it at (null where it could not).
   *
   * `remainingStops` beside it is what a map marks with, and it drops the stops
   * the client could not place; this is what a reader reads, and it drops
   * nothing — the lap the player wrote is the lap they want to see. With `stop`
   * it says all three things at once: what is behind, what is being walked to,
   * and what is still owed. The last of those is the one a player acts on and
   * the only one the card never showed.
   */
  everyStop: NamedRoom[];
  /** Laps completed since it started. */
  laps: number;
  reason: string | null;
  /**
   * The lap stopped on failed legs and the client will not try it again: the
   * tries are spent, or `walk.retryFailedLoop` is 0 (`LoopRetry`). The
   * crossing into it is the alert (`loopNotices`).
   */
  gaveUp: boolean;
  hold: LoopHold;
  /** What a `health`, `mana` or `retreated` hold waits for; null for every other. */
  need: LoopNeed | null;
  /** When this run started, epoch ms; null while nothing has. */
  startedAt: number | null;
  /**
   * The character's experience when the run started, or null when it was not
   * known then — in which case nothing about experience made is claimed.
   */
  expAtStart: number | null;
  /**
   * Whether this run has stood on the loop since Start or play. False while
   * the first leg is the walk out to it, which the Navigation card draws as
   * routing (`navigationFace`).
   */
  reached: boolean;
  /** Which way round a bounce loop is being walked. Always true otherwise. */
  forward: boolean;
  bounce: boolean;
  /** What the hunt that started this run expected it to pay (todo 127); null for any other run. */
  expected: LoopExpected | null;
  /**
   * Where the run's exp rate is measured from: the start, or the last stop or
   * escape that set it going again (`LoopRunner.rateSince`). Null while unread.
   */
  rateFrom: { at: number; exp: number } | null;
  /** How long after `rateFrom` the rate is first said (`walk.expRateGraceMinutes`). */
  rateGraceMs: number;
  /**
   * Steps each leg of this run took as walked, the least seen per leg and in
   * no order (`LegSteps`); empty until a leg has been walked. What the card
   * prices the load against (`shared/loadCost.ts`).
   */
  legSteps: readonly number[];
  /** The clock a running lap is standing still for, or null. */
  wait: LoopWait | null;
}

/**
 * Where an expected exp rate came from: paid here at this level, paid here a
 * level or two away, the model at the realm's pace, or the model.
 */
export type ExpectedFrom = 'measured' | 'nearby' | 'paced' | 'formula';

/** The survey's figures for a run the hunt started, for the log and the Navigation card. */
export interface LoopExpected {
  perHour: number;
  from: ExpectedFrom;
  /** The spot's first monster, which the figures below are its. */
  mob: string | null;
  roundsPerKill: number | null;
  /** Hit points a round the monster costs (`Menace.perRound`). */
  perRound: number | null;
}

/**
 * Exp an hour since `from`, or null until `graceMs` has passed or while
 * either figure is unread: the first minutes of a run are the walk out.
 */
export function expRateSince(
  from: { at: number; exp: number } | null,
  exp: number | null,
  now: number,
  graceMs: number
): { perHour: number; minutes: number } | null {
  if (from === null || exp === null) return null;
  const perHour = ratePerHour(exp - from.exp, now - from.at, graceMs);
  return perHour === null ? null : { perHour, minutes: (now - from.at) / 60_000 };
}

export const NO_LOOP: LoopProgress = {
  status: 'idle',
  name: null,
  stop: 0,
  stops: 0,
  stopName: null,
  remainingStops: [],
  everyStop: [],
  laps: 0,
  reason: null,
  gaveUp: false,
  hold: null,
  need: null,
  startedAt: null,
  expAtStart: null,
  reached: false,
  forward: true,
  bounce: false,
  expected: null,
  rateFrom: null,
  rateGraceMs: 0,
  legSteps: [],
  wait: null
};

/** What one path file came to. */
export type MegamudPath =
  | {
      ok: true;
      file: string;
      /** `Area: Title`, as the shipped shelf names them. */
      name: string;
      /** The fewest rooms whose routes reproduce the walk; closed on the first for a ring. */
      picks: RoomId[];
      closed: boolean;
      /** Steps that may have moved the character where the realm cannot follow. */
      unread: number;
      /** What each stop states beside its room, from one of this client's own loop files; a path file states none. */
      timing?: StopTimings;
    }
  | { ok: false; file: string; reason: MegamudRefusal };

/**
 * What the loop builder holds beside its waypoints, by room: the seconds to
 * wait at each (`LoopStop.linger`), each one's regen (`every`), and the one
 * the lap stays at (`stay`).
 */
export interface StopTimings {
  lingers: Record<RoomId, number>;
  regens: Record<RoomId, number>;
  stay: RoomId | null;
  /** Each stop's other options, by room (`StopOptions`). */
  options: Record<RoomId, StopOptions>;
  /** What the loop states beside its stops that the builder keeps as read. */
  beside: Pick<
    Loop,
    | 'avoid'
    | 'pathFile'
    | 'arriveAfter'
    | 'passThrough'
    | 'passBelow'
    | 'runToBosses'
    | 'byRefill'
    | 'supplies'
  >;
}

export type MegamudRefusal = 'header' | 'start' | 'steps' | 'tiny';

/** The most text one path file may be: the largest of MegaMUD's 488 is a few kilobytes. */
export const MEGAMUD_FILE_LIMIT = 256 * 1024;

/** The most path files one import takes. */
export const MEGAMUD_FILES_MAX = 100;
