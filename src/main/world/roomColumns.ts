/**
 * Room columns of the world file read as typed values, parsed rather than
 * cast (`WorldGraph.toRoom`): an exit's levers (format 23) and a list of
 * monster rows (format 61), each list kept once however many rooms name it,
 * and the exits with the phrases that take them.
 */
import {
  DIRECTIONS,
  phraseKey,
  type Requirement,
  type RequirementAction,
  type WorldExit
} from '../../shared/world';
import type { BuiltExit } from './buildRealm';
import { parseInstruction } from './instructions';

/**
 * A room's exits, in exit order. `join` adds what the realm's tables say an
 * exit's requirement does, which the caller holds.
 */
export function readExits(
  raw: unknown,
  join: (requirement: Requirement, onMap: number) => void
): WorldExit[] {
  const exits: WorldExit[] = [];
  const rawExits = (raw ?? {}) as Record<string, BuiltExit>;
  for (const direction of DIRECTIONS) {
    const exit = rawExits[direction];
    if (!exit) continue;
    const requirement = parseInstruction(exit.i);
    /*
     * The levers the build joined onto this exit — format 23. On the
     * requirement rather than beside it, because everything that acts on an
     * exit's condition already reads the requirement: `edgePenalty` prices
     * it, `describeObstacle` names it and `Walker` sends it, and none of the
     * three is handed the room.
     */
    const levers = readActions(exit.a);
    if (requirement !== null && levers.length > 0) requirement.actions = levers;
    // The room's own spell opens this door on that share of its ticks (format 92).
    const opens = requirement?.kind === 'door' ? asShare(exit.o) : null;
    if (requirement !== null && opens !== null) requirement.spellOpens = { chance: opens };
    if (requirement !== null) join(requirement, exit.m);
    exits.push({ direction, map: exit.m, room: exit.r, requirement });
  }
  return firstTakesPhrase(exits);
}

/** A share of tries as the file states one: above 0 and at most 1, else null. */
function asShare(raw: unknown): number | null {
  return typeof raw === 'number' && raw > 0 && raw <= 1 ? raw : null;
}

/**
 * A room's exits with each typed phrase left on the first exit that lists it.
 *
 * The server answers a phrase with the first exit, in exit order, whose list
 * holds it (`Player.cs:2009` returns on the first match in `Room.RoomActions`,
 * built over the exits `RoomManager.cs:388` sorts by direction), so a later
 * `Text:` exit listing the same words is never the one taken. Rhudaur,
 * Massive Doors 2/2519 lists `go alley` east and
 * west: on stock MajorMUD the phrase landed in the east alley every one of 98
 * times (session logs, 2026-12-01), and a lap planned through the west one
 * walked out and back until it stopped. A text exit left with no phrase is
 * dropped, since nothing typed takes it. `exits` is in exit order.
 */
function firstTakesPhrase(exits: readonly WorldExit[]): WorldExit[] {
  const taken = new Set<string>();
  const kept: WorldExit[] = [];
  for (const exit of exits) {
    const phrases = exit.requirement?.kind === 'text' ? exit.requirement.commands : undefined;
    if (exit.requirement === null || phrases === undefined) {
      kept.push(exit);
      continue;
    }
    const free = phrases.filter((phrase) => !taken.has(phraseKey(phrase)));
    for (const phrase of free) taken.add(phraseKey(phrase));
    if (free.length === phrases.length) kept.push(exit);
    else if (free.length > 0) {
      kept.push({ ...exit, requirement: { ...exit.requirement, commands: free } });
    }
  }
  return kept;
}

/**
 * The levers on one exit, parsed rather than cast — format 23.
 *
 * Every other field in `parseRoom` is type-checked and this one was taken
 * wholesale, while `describeObstacle` and `Levers.pullLevers` both reach
 * `act.say[0]!` behind a non-null assertion. A realm whose `Action …` cell has
 * a shape this build does not expect would put `undefined` into the obstacle
 * chip and give the walker a rung that sends nothing, returns true and spends
 * a lever budget. Parse, do not validate — the reviewer's find, 2026-09-06.
 *
 * A member that will not parse drops the **whole** list rather than shortening
 * it: `openableHere` counts what is left against nothing, so half a lever set
 * would read as a passage this room can open when it cannot.
 */
export function readActions(raw: unknown): RequirementAction[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const actions: RequirementAction[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return [];
    const record = entry as Record<string, unknown>;
    const say = record['say'];
    if (!Array.isArray(say) || say.length === 0) return [];
    if (!say.every((phrase): phrase is string => typeof phrase === 'string' && phrase.length > 0)) {
      return [];
    }
    const action: RequirementAction = { say: [...say] };
    const item = record['item'];
    if (item !== undefined) {
      if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) return [];
      action.item = item;
    }
    const at = record['at'];
    if (at !== undefined) {
      if (typeof at !== 'object' || at === null) return [];
      const place = at as Record<string, unknown>;
      if (typeof place['map'] !== 'number' || typeof place['room'] !== 'number') return [];
      action.at = { map: place['map'], room: place['room'] };
    }
    actions.push(action);
  }
  return actions;
}

/**
 * A list of monster row ids, or null where the cell holds none or anything
 * but positive integers. `kept` holds each distinct list once: 39,097 of
 * Paradigm's rooms name 775 lists of their group's rows.
 */
export function readRows(
  raw: unknown,
  kept: Map<string, readonly number[]>
): readonly number[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  if (!raw.every((id): id is number => Number.isInteger(id) && (id as number) > 0)) return null;
  const key = raw.join(',');
  const known = kept.get(key);
  if (known !== undefined) return known;
  const rows: readonly number[] = [...raw];
  kept.set(key, rows);
  return rows;
}
