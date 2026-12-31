/**
 * What the character was doing when the app last saw it: the lap, the route
 * the player asked for and the party, kept in the character's own record so a
 * quit and a relaunch carry them as a dropped connection does (todo 01,
 * 2026-09-30). See `mudengine-session` › *Every close carries the loop and
 * the route*.
 *
 * Dependency-free like everything in `shared/`.
 */
import { asLoops, type Loop } from './loops';
import { isRecord } from './values';
import type { WalkBound } from './walk';
import { asRoomIds, type Route } from './world';

/** A lap and its place round it, as `LoopRunner` holds them. */
export interface CarriedLap {
  /** Whole, because a hunt's loop is filed nowhere and its name alone could not bring it back. */
  loop: Loop;
  index: number;
  forward: boolean;
  laps: number;
  /** The stop the lap last arrived at, which a run leg leaves from (`Loop.runToBosses`); absent before the first. */
  leftFrom?: number;
  /** False for a stopped lap, which is carried with its place kept and walks nothing. */
  running: boolean;
  reason: string | null;
  startedAt: number | null;
  /** When the lap was reached after the player last started it; see `LoopRunner.beginLap`. */
  lapBegunAt: number | null;
  /** The player ran to the loop and it is not reached yet, so the way in is still run. */
  runsIn?: boolean;
  expAtStart: number | null;
}

/** The route the player asked for, by where it ends. `run` is *Run it*. */
export interface CarriedRoute extends WalkBound {
  run: boolean;
}

/** `route` as a journey owed, to be planned again from wherever it is taken up; null for no steps. */
export function carriedRoute(route: Route, run: boolean): CarriedRoute | null {
  const last = route.steps.at(-1);
  if (last === undefined) return null;
  return { to: last.to, name: last.name, run, stopsBefore: route.stopsBefore };
}

/**
 * Somebody the party had: `droppedAt` is when it lost them to a hangup or a
 * quit, null while they are in it. `quit` says it was a quit, which is owed an
 * invite and never waited for; it is false while they are in the party.
 */
export interface CarriedMember {
  name: string;
  droppedAt: number | null;
  quit: boolean;
}

/** The party as `PartyRejoin` keeps it: the members this character leads, or the leader it follows. */
export type CarriedParty =
  { kind: 'leading'; members: CarriedMember[] } | { kind: 'following'; leader: CarriedMember };

export interface Underway {
  lap: CarriedLap | null;
  route: CarriedRoute | null;
  party: CarriedParty | null;
  /**
   * A run turned auto-combat off and had not given it back. What a run turns
   * off is the run's, so the next dial gives it back (2026-10-08: Soul's run
   * ended short on one launch and the next fought nothing for eight hours).
   */
  combatOffForRun: boolean;
  /**
   * The client hung up for safety, and only a person's Connect ends that, a
   * relaunch included (2026-12-05: Cretin's container restarted and dialled
   * back in beside what it had hung up on).
   */
  hungUp: KeptHangUp | null;
}

/** A hangup the client chose: when, and why in the words its notice said. */
export interface KeptHangUp {
  at: number;
  why: string;
}

export const NOTHING_UNDERWAY: Underway = {
  lap: null,
  route: null,
  party: null,
  combatOffForRun: false,
  hungUp: null
};

/** Where `Underway` is kept between launches. Written as it changes, read at `connect`. */
export interface UnderwaySink {
  recallUnderway(): Underway;
  rememberUnderway(underway: Underway): void;
}

/** Who keeps the party the record carries (`PartyRejoin`), as `CarryOver` reads and restores it. */
export interface PartyCarrier {
  readonly carried: CarriedParty | null;
  /** At a dial: the party the record carried, lost with the link; `underway` where a lap or route was carried too. */
  carry(party: CarriedParty | null, underway: boolean): void;
  /** The record's writer, called whenever `carried` moves; one, set at composition, a second replaces it. */
  writeWith(write: () => void): void;
}

/** The sink for a session with nowhere to write: nothing was underway, and nothing is kept. */
export const NO_UNDERWAY: UnderwaySink = {
  recallUnderway: () => NOTHING_UNDERWAY,
  rememberUnderway: () => {}
};

/** Whether two readings say the same; the lap's loop is compared by reference, as the runner holds one. */
export function sameUnderway(a: Underway, b: Underway): boolean {
  return sameLap(a.lap, b.lap) && sameBesideTheLap(a, b);
}

/**
 * Whether two readings differ only in where the lap is round its loop: the
 * stop, the direction, the laps walked and when this one began. Every stop
 * moves those, and a lap taken up a few stops back walks them again; which
 * loop is walked, and whether it is, is the rest.
 */
export function onlyTheLapsPlaceMoved(a: Underway, b: Underway): boolean {
  return (
    a.lap !== null &&
    b.lap !== null &&
    sameLapBesideItsPlace(a.lap, b.lap) &&
    !sameLapPlace(a.lap, b.lap) &&
    sameBesideTheLap(a, b)
  );
}

function sameBesideTheLap(a: Underway, b: Underway): boolean {
  return (
    sameRoute(a.route, b.route) &&
    sameParty(a.party, b.party) &&
    a.combatOffForRun === b.combatOffForRun &&
    a.hungUp?.at === b.hungUp?.at &&
    a.hungUp?.why === b.hungUp?.why
  );
}

function sameLap(a: CarriedLap | null, b: CarriedLap | null): boolean {
  if (a === null || b === null) return a === b;
  return sameLapBesideItsPlace(a, b) && sameLapPlace(a, b);
}

function sameLapBesideItsPlace(a: CarriedLap, b: CarriedLap): boolean {
  return (
    a.loop === b.loop &&
    a.running === b.running &&
    a.reason === b.reason &&
    a.startedAt === b.startedAt &&
    a.expAtStart === b.expAtStart
  );
}

function sameLapPlace(a: CarriedLap, b: CarriedLap): boolean {
  return (
    a.index === b.index &&
    a.forward === b.forward &&
    a.laps === b.laps &&
    a.leftFrom === b.leftFrom &&
    a.lapBegunAt === b.lapBegunAt &&
    a.runsIn === b.runsIn
  );
}

function sameRoute(a: CarriedRoute | null, b: CarriedRoute | null): boolean {
  if (a === null || b === null) return a === b;
  return a.to === b.to && a.name === b.name && a.run === b.run && a.stopsBefore === b.stopsBefore;
}

function sameParty(a: CarriedParty | null, b: CarriedParty | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === 'following') return b.kind === 'following' && sameMember(a.leader, b.leader);
  return (
    b.kind === 'leading' &&
    a.members.length === b.members.length &&
    a.members.every((member, i) => sameMember(member, b.members[i]))
  );
}

function sameMember(a: CarriedMember, b: CarriedMember | undefined): boolean {
  return b !== undefined && a.name === b.name && a.droppedAt === b.droppedAt && a.quit === b.quit;
}

/** Parses a record read off disk. A part that does not parse is nothing carried, never a guess. */
export function asUnderway(value: unknown): Underway {
  if (!isRecord(value)) return NOTHING_UNDERWAY;
  return {
    lap: asLap(value['lap']),
    route: asCarriedRoute(value['route']),
    party: asCarriedParty(value['party']),
    combatOffForRun: value['combatOffForRun'] === true,
    hungUp: asKeptHangUp(value['hungUp'])
  };
}

function asKeptHangUp(value: unknown): KeptHangUp | null {
  if (!isRecord(value)) return null;
  const at = clock(value['at']);
  const { why } = value;
  return at === null || typeof why !== 'string' ? null : { at, why };
}

function asLap(value: unknown): CarriedLap | null {
  if (!isRecord(value)) return null;
  const loop = asLoops([value['loop']])[0];
  const index = value['index'];
  if (loop === undefined || !Number.isInteger(index)) return null;
  if ((index as number) < 0 || (index as number) >= loop.stops.length) return null;
  if (typeof value['forward'] !== 'boolean' || typeof value['running'] !== 'boolean') return null;
  const laps = value['laps'];
  const leftFrom = value['leftFrom'];
  const placed =
    Number.isInteger(leftFrom) &&
    (leftFrom as number) >= 0 &&
    (leftFrom as number) < loop.stops.length;
  return {
    loop,
    index: index as number,
    forward: value['forward'],
    laps: Number.isInteger(laps) && (laps as number) >= 0 ? (laps as number) : 0,
    ...(placed ? { leftFrom: leftFrom as number } : {}),
    running: value['running'],
    reason: typeof value['reason'] === 'string' ? value['reason'] : null,
    startedAt: clock(value['startedAt']),
    lapBegunAt: clock(value['lapBegunAt']),
    ...(value['runsIn'] === true ? { runsIn: true } : {}),
    expAtStart: clock(value['expAtStart'])
  };
}

function asCarriedRoute(value: unknown): CarriedRoute | null {
  if (!isRecord(value)) return null;
  const to = asRoomIds([value['to']], 1)?.[0];
  const { name, run } = value;
  if (to === undefined || typeof name !== 'string' || typeof run !== 'boolean') return null;
  if (value['stopsBefore'] === undefined) return { to, name, run };
  // An unreadable one carries nothing: walked without it, the way goes into the room.
  const stopsBefore = asRoomIds([value['stopsBefore']], 1)?.[0];
  return stopsBefore === undefined ? null : { to, name, run, stopsBefore };
}

function asCarriedParty(value: unknown): CarriedParty | null {
  if (!isRecord(value)) return null;
  if (value['kind'] === 'following') {
    const leader = asCarriedMember(value['leader']);
    return leader === null ? null : { kind: 'following', leader };
  }
  if (value['kind'] !== 'leading' || !Array.isArray(value['members'])) return null;
  const members = value['members'].flatMap((entry: unknown) => asCarriedMember(entry) ?? []);
  return members.length === 0 ? null : { kind: 'leading', members };
}

/** A player's name is one word (`invite <name>`); anything else is not carried. */
function asCarriedMember(value: unknown): CarriedMember | null {
  if (!isRecord(value)) return null;
  const { name } = value;
  if (typeof name !== 'string' || !/^\w+$/.test(name)) return null;
  const droppedAt = clock(value['droppedAt']);
  // Before 2026-11-02 a quit was never carried, so a record without the word holds hangups only.
  return { name, droppedAt, quit: droppedAt !== null && value['quit'] === true };
}

/** A figure the runner may not have had: null stays null, never zero. */
function clock(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
