/**
 * The loop builder's decisions, as values rather than as a card's tangle of
 * state.
 *
 * Here rather than in `LoopBuilderCard` for the reason `lib/table.ts` and
 * `lib/loops.ts` give: this is where the edge cases are — what a second click
 * on the start means, when a draft is a loop and when it is a route, which
 * steps of a leg are worth listing — and a decision inside a component can
 * only be tested by rendering it, which this suite has no DOM for.
 */
import {
  splitStop,
  staysAt,
  takesOff,
  type Loop,
  type LoopStop,
  type StopOptions,
  type StopTimings
} from '@shared/loops';
import { pairKey } from '@shared/map';
import { DIRECTIONS, type LoopDraft, type RoomId, type RouteStep } from '@shared/world';

/**
 * How the lap goes round, set on the builder's switch rather than read off the
 * clicks: `loop` walks from the last stop back to the first, `bounce` walks
 * the stops back the way it came (the file's `bounce: true`). Clicking the
 * start again to close a loop read as nothing happening (Ray, 2026-12-22).
 */
export type LoopShape = 'loop' | 'bounce';
export const LOOP_SHAPES: readonly LoopShape[] = ['loop', 'bounce'];

/**
 * What a click on a room does to the picks: the first is the start, any room
 * not picked yet is the next stop, and a room already a stop is `null`, which
 * the card answers by selecting that stop. `null` rather than the same list,
 * so an edit is told from a click that made none and undo stays honest.
 */
export function pickRoom(picks: readonly RoomId[], room: RoomId): RoomId[] | null {
  return picks.includes(room) ? null : [...picks, room];
}

/** The rooms the plan is asked for: a loop's picks with the first again, so its closing leg is drawn. */
export function plannedPicks(picks: readonly RoomId[], shape: LoopShape): RoomId[] {
  const first = picks[0];
  return shape === 'loop' && first !== undefined && picks.length >= 2
    ? [...picks, first]
    : [...picks];
}

/**
 * A loop's picks as opened from a file or a read: a ring comes closed on its
 * first room, which the picks no longer hold, and states the switch.
 */
export function openedPicks(
  picks: readonly RoomId[],
  closed: boolean
): { picks: RoomId[]; shape: LoopShape } {
  const ringed = closed && picks.length >= 2 && picks[0] === picks[picks.length - 1];
  return { picks: ringed ? picks.slice(0, -1) : [...picks], shape: closed ? 'loop' : 'bounce' };
}

/**
 * What the picks add up to: nothing, a start with nothing to walk yet, or,
 * from two stops, the shape the switch says (`route` for there and back).
 */
export type DraftShape = 'empty' | 'start' | 'route' | 'loop';

export function shapeOf(picks: readonly RoomId[], shape: LoopShape): DraftShape {
  if (picks.length === 0) return 'empty';
  if (picks.length === 1) return 'start';
  switch (shape) {
    case 'loop':
      return 'loop';
    case 'bounce':
      return 'route';
    default: {
      const unreachable: never = shape;
      return unreachable;
    }
  }
}

/** The rooms each leg of a plan walks, its first room included. */
export function legRooms(draft: LoopDraft): RoomId[][] {
  return draft.legs.map((leg) => [leg.from, ...leg.route.steps.map((step) => step.to)]);
}

/**
 * For each leg, whether it walks a corridor an earlier leg already walked,
 * either way: Ray's 1101 → 1079 → 1081 loop comes home over the way out, and
 * drawn as one line that looked like a route.
 */
export function walksBack(legs: readonly (readonly RoomId[])[]): boolean[] {
  const walked = new Set<string>();
  return legs.map((rooms) => {
    const keys = rooms.slice(1).map((to, at) => pairKey(rooms[at]!, to));
    const again = keys.some((key) => walked.has(key));
    for (const key of keys) walked.add(key);
    return again;
  });
}

/**
 * Whether the waypoint at `room` can be the one the lap stays at, given the
 * regens typed beside the draft's `waypoints`: `staysAt`'s answer for it
 * marked `stay`. A regen typed for a waypoint since removed counts for nothing.
 */
export function mayStay(
  regens: Readonly<Record<RoomId, number>>,
  room: RoomId,
  waypoints: readonly RoomId[]
): boolean {
  const clocked = (id: RoomId): LoopStop => {
    const every = regens[id] ?? 0;
    return { room: id, ...(every > 0 ? { every } : {}) };
  };
  return staysAt({ ...clocked(room), stay: true }, waypoints.map(clocked));
}

/**
 * The loop the draft would be saved as, or null while there is nothing to save.
 *
 * The stops are the picks, in order. A **loop** is saved without its closing
 * leg, which the runner plans itself (`nextStop` wraps); a **route** is saved
 * with `bounce`, this client's there-and-back. Either is saved with `prefer`
 * when the player leaves the toggle on, so the router follows it wherever it
 * can for every route this character plans afterwards. A plan for other picks
 * than these (an answer still on its way) saves nothing.
 *
 * A stop is written with the seconds typed beside it as its `linger`, its
 * regen as `every`, and `stay` on the one the lap stays at.
 *
 * Every stop is written with its coordinates behind the name
 * (`Town Gates 1/2150`), because thirteen rooms are called Town Gates and a
 * stop named by name alone would be refused as ambiguous the night it was
 * walked. A blocked leg saves nothing: a loop with a door in it that the
 * character cannot open is a loop that stops there.
 */
export function loopFor(
  draft: LoopDraft,
  picks: readonly RoomId[],
  lap: LoopShape,
  name: string,
  prefer: boolean,
  { lingers = {}, regens = {}, stay = null, options = {}, beside = {} }: Partial<StopTimings> = {}
): Loop | null {
  const shape = shapeOf(picks, lap);
  if (shape === 'empty' || shape === 'start') return null;
  if (draft.legs.some((leg) => leg.route.blocked)) return null;
  const asked = plannedPicks(picks, lap);
  if (draft.legs.length !== asked.length - 1) return null;
  if (asked.some((id, at) => draft.waypoints[at]?.id !== id)) return null;
  const trimmed = name.trim();
  if (trimmed.length === 0) return null;

  // A wait typed beside a waypoint, in seconds; none walks straight on.
  const named = draft.waypoints.slice(0, picks.length);
  const rooms = named.map((stop) => stop.id);
  const stops: LoopStop[] = named.map((stop) => {
    const linger = lingers[stop.id] ?? 0;
    const every = regens[stop.id] ?? 0;
    return {
      room: `${stop.name} ${stop.id}`,
      ...(linger > 0 ? { linger } : {}),
      ...(every > 0 ? { every } : {}),
      ...(stay === stop.id && mayStay(regens, stop.id, rooms) ? { stay: true as const } : {}),
      // Options set on a room no longer a waypoint are dropped with it.
      ...(options[stop.id] ?? {})
    };
  });
  if (stops.length < 2) return null;
  return {
    name: trimmed,
    stops,
    // A route is walked there and back; a loop rings round.
    ...(shape === 'route' ? { bounce: true } : {}),
    // Preferred when the player says so — the card's toggle, on by default:
    // the router then follows its corridors for every route this character
    // plans afterwards, which is what saving a way somebody drew is for, and
    // what makes the way drawn the way walked (`loopDraft.ts`).
    ...(prefer ? { prefer: true } : {}),
    ...beside
  };
}

/**
 * A name to offer before the player types one: where it starts and where it
 * ends, or the one place a loop goes round from.
 *
 * Offered rather than imposed — the field is editable and the name is what
 * the palette and the card address the loop by, so a person will usually
 * want their own word for it. Nothing while there is nothing to name.
 */
export function suggestedName(
  draft: LoopDraft,
  picks: readonly RoomId[],
  lap: LoopShape,
  join: (from: string, to: string) => string,
  round: (place: string) => string
): string {
  const shape = shapeOf(picks, lap);
  const first = draft.waypoints[0];
  const last = draft.waypoints[picks.length - 1];
  if (first === undefined || last === undefined) return '';
  if (shape === 'loop') return round(first.name);
  if (shape === 'route') return join(first.name, last.name);
  return '';
}

/**
 * The steps of a leg worth listing under its waypoint.
 *
 * A leg is mostly compass directions through rooms the player will not read
 * one by one; what they read the list for is what the walk *needs* — a key,
 * a level, a lock to pick, a toll, a trap to take — and what it *sends* that
 * is not a direction: a `Text:` exit's phrase, a portal's command. Those are
 * the steps that decide whether this character can walk it, so those are the
 * ones shown, each with its place in the leg so a reader can count.
 */
export function notableSteps(steps: readonly RouteStep[]): Array<{ at: number; step: RouteStep }> {
  const out: Array<{ at: number; step: RouteStep }> = [];
  steps.forEach((step, index) => {
    const plain = step.direction !== 'portal' && isBareDirection(step.command);
    if (step.requirement === null && plain) return;
    out.push({ at: index + 1, step });
  });
  return out;
}

/** Whether a command is one of the ten compass words and nothing more. */
function isBareDirection(command: string): boolean {
  return (DIRECTIONS as readonly string[]).includes(command.trim().toLowerCase());
}

/**
 * The waypoints as `splitStop` would read them back, for the list: the name
 * and the coordinates apart, exactly as the saved file will state them.
 */
export function stopParts(stop: LoopStop): { name: string; at: string | null } {
  const { name, at } = splitStop(stop);
  return { name, at: at === null ? null : `${at.map}/${at.room}` };
}

/**
 * The stop options the builder draws as chips, MegaMUD's room flags by their
 * names there (issue 11): a stash point, Rest Up Here, Don't Rest Here,
 * Don't Attack Here, Stop Before Entering. The two rests are one key, so
 * turning one on turns the other off.
 */
export const STOP_FLAGS = ['stash', 'restFull', 'restNever', 'noAttack', 'stopBefore'] as const;
export type StopFlag = (typeof STOP_FLAGS)[number];

/** Whether `flag` is on in a stop's options. */
export function flagOn(options: StopOptions | undefined, flag: StopFlag): boolean {
  switch (flag) {
    case 'stash':
      return options?.stash !== undefined;
    case 'restFull':
      return options?.rest === 'full';
    case 'restNever':
      return options?.rest === 'never';
    case 'noAttack':
      return options?.attack === false;
    case 'stopBefore':
      return options?.stopBefore === true;
  }
}

/** A stop's options with `flag` turned on or off; a key turned off is absent, as a file states it. */
export function withFlag(
  options: StopOptions | undefined,
  flag: StopFlag,
  on: boolean
): StopOptions {
  // Every key the stop states is kept; only the flag's own key changes.
  const next: { -readonly [K in keyof StopOptions]: StopOptions[K] } = { ...options };
  const stash = options?.stash;
  switch (flag) {
    case 'stash':
      if (on) next.stash = stash ?? true;
      else delete next.stash;
      break;
    case 'restFull':
    case 'restNever':
      if (on) next.rest = flag === 'restFull' ? 'full' : 'never';
      else if (flagOn(options, flag)) delete next.rest;
      break;
    case 'noAttack':
      if (on) next.attack = false;
      else delete next.attack;
      break;
    case 'stopBefore':
      if (on) next.stopBefore = true;
      else delete next.stopBefore;
      break;
  }
  return next;
}

/** A stop's commands as one line, `;` between them, the way the talk box takes several. */
export function commandsLine(options: StopOptions | undefined): string {
  return (options?.commands ?? []).join('; ');
}

/**
 * A stop's options with its commands read off one line; an empty line states
 * none. A command that walks is left out, as reading the file would drop it.
 */
export function withCommands(options: StopOptions | undefined, line: string): StopOptions {
  const commands = line
    .split(';')
    .map((command) => command.trim())
    .filter((command) => command.length > 0 && !takesOff(command));
  const { commands: _was, ...rest } = options ?? {};
  return commands.length > 0 ? { ...rest, commands } : rest;
}
