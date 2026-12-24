/**
 * The timed passages: a way in casts a spell that ends in harm (`holding
 * breath`, 25 ticks, then `drowning`, then death), and a way out casts the one
 * that lifts it. Read once at load (`passageFrom`), then asked of a walk: how
 * long it stays under the spell, whether that outlasts it, and what worn stops
 * it. Cretin drowned 27 rooms into the 45 to the Ice Jewel Cave on 2026-12-24
 * with no gnomish fish-helm. `mudengine-world` › `parts/routing.md`.
 */
import { spellWounds } from '../../../shared/abilities';
import { equipBlock, type Wearer } from '../../../shared/gear';
import { bareName } from '../../../shared/items';
import {
  nameAnswersTo,
  type Corridor,
  type PassageRoom,
  type Requirement,
  type RoomId,
  type RouteHazard,
  type RouteStep,
  type WorldItem,
  type WorldRoom,
  type WorldSpell
} from '../../../shared/world';
import type { PortalExit } from '../RoomIndex';
import type { SweepRules } from './sweep';
import { tuning } from '../../app/tuning';

/** An item that stops a passage's spell while it is worn: the gnomish fish-helm. */
type PassageStopper = NonNullable<Corridor['stoppers']>[number];

/** The passage a room is under, from that room: `WorldGraph.spellOver`. */
export type SpellOver = (room: RoomId) => PassageRoom | null;

/** What `passageFrom` reads of the realm. */
export interface PassageRealm {
  sweepFrom(from: RoomId, rules: SweepRules): Map<RoomId, number>;
  /** Whether a spell, or what it ends in, takes one of `spells` off (`Catalogue.killsAny`). */
  killsAny(spell: number, spells: ReadonlySet<number>): boolean;
  /** Every item the realm names. */
  items(): Iterable<WorldItem>;
}

/** The spells an exit casts on whoever takes it, before the move and after. */
export function exitCasts(requirement: Requirement | null): number[] {
  return [requirement?.castPre, requirement?.castPost].filter(
    (spell): spell is number => spell !== undefined && spell > 0
  );
}

/** Whether a chain's spell at `at` wounds by lasting or by following another: `fall` lands once and is no passage. */
const harms = (spell: WorldSpell, at: number): boolean =>
  (at > 0 || (spell.duration ?? 0) > 0) && spellWounds(spell);

/**
 * Whether a worn item that negates `negates` takes the harm out of the chain:
 * a negated spell never lands (`Spell.cs:970-1000`), so nothing it ends in
 * does either. One that negates only the last still leaves `drowning`.
 */
function stops(chain: readonly WorldSpell[], negates: readonly number[]): boolean {
  for (const [at, spell] of chain.entries()) {
    if (negates.includes(spell.id)) return true;
    if (harms(spell, at)) return false;
  }
  return false;
}

/**
 * The passage a way in opens at `landing`, with every room under its spell;
 * null where the chain does no harm. The rooms are swept from the landing to
 * each exit whose cast lifts the chain, and `rooms` is the furthest such exit
 * within the spell's ticks: the nearest is often the way back. No duration, or
 * no way out within it, is `ends: false`. An area with no end within
 * `world.passageReach` moves has no way out the realm states, and only the
 * rooms the spell lasts for are under it.
 */
export function passageFrom(
  chain: readonly WorldSpell[],
  landing: RoomId,
  realm: PassageRealm
): { corridor: Corridor; under: ReadonlyMap<RoomId, PassageRoom> } | null {
  const first = chain[0];
  if (first === undefined || !chain.some(harms)) return null;
  const lifts = new Set(chain.map((spell) => spell.id));
  const ticks = first.duration;
  const most = tuning().world.passageReach;
  // The exit table's rooms and no teleport: the portals are being linked as
  // this runs, and a passage is left by its exits.
  const underFrom = (room: RoomId, reach: number, out: (moves: number) => void) =>
    realm.sweepFrom(room, {
      lands: 'table',
      portals: false,
      walks: (exit, here) => {
        if (!exitCasts(exit.requirement).some((spell) => realm.killsAny(spell, lifts)))
          return here + 1 < reach;
        out(here + 1);
        return false;
      }
    });
  const outs: number[] = [];
  const whole = underFrom(landing, most, (moves) => outs.push(moves));
  const sealed = Math.max(...whole.values()) < most - 1;
  const rooms = sealed || ticks === undefined ? whole : underFrom(landing, ticks, () => undefined);
  const endAt = Math.max(0, ...outs.filter((moves) => moves <= (ticks ?? most)));
  const stoppers = [...realm.items()]
    .filter((item) => stops(chain, item.negates ?? []))
    .map(({ id, name }) => ({ id, name }));
  const ends = endAt > 0;
  const corridor: Corridor = {
    spell: first.id,
    name: first.name,
    rooms: ends ? endAt : rooms.size,
    ends,
    ...(ticks === undefined ? {} : { ticks }),
    ...(chain[1] === undefined ? {} : { then: chain[1].name }),
    ...(stoppers.length === 0 ? {} : { stoppers })
  };
  const under = new Map<RoomId, PassageRoom>();
  const reach = sealed ? most : (ticks ?? most);
  for (const [room, deep] of rooms) {
    let out: number | undefined;
    underFrom(room, reach, (moves) => (out = Math.min(out ?? moves, moves)));
    under.set(room, { ...corridor, in: deep, ...(out === undefined ? {} : { out }) });
  }
  return { corridor, under };
}

/** A passage as one walk crosses it. */
export interface WalkedPassage extends Corridor {
  /** Where among the walk's rooms it begins. */
  at: number;
  /** How many of the walk's rooms are under it, in a row. */
  walked: number;
  /**
   * Whether the walk stays under it longer than it lasts, a tick a move. One
   * that stops inside owes the way out as well, and one that begins inside has
   * spent at least the moves in to where it stands. A spell of no stated
   * length, or a room with no way out, always does.
   */
  outlasts: boolean;
}

/**
 * The timed passages a walk from `from` through `rooms` is under, for the
 * route's hazards, the quest plan's snags, the step in and a led party alike.
 * A walk that begins under the spell and leaves it names none: going on out is
 * what helps. One that begins and ends inside is named at its first room, so a
 * way in taken in two walks is judged as one. `lap` is the stops of the lap
 * being walked: with every one of them under the spell it goes round there
 * until the spell runs out, however short it is.
 */
export function passagesThrough(
  from: RoomId | null,
  rooms: readonly RoomId[],
  spellOver: SpellOver,
  lap: readonly RoomId[] = []
): WalkedPassage[] {
  const found: WalkedPassage[] = [];
  const start = from === null ? null : spellOver(from);
  let at = 0;
  while (at < rooms.length) {
    const passage = spellOver(rooms[at]!);
    if (passage === null) {
      at += 1;
      continue;
    }
    let end = at + 1;
    while (end < rooms.length && spellOver(rooms[end]!)?.spell === passage.spell) end += 1;
    const inside = end === rooms.length;
    const begun = at === 0 && start?.spell === passage.spell ? start.in : null;
    if (inside || begun === null) {
      const { in: _in, out: _out, ...corridor } = passage;
      const walked = end - at;
      // The way in lands in the first room at no moves; the last move out is one more.
      const spent = begun === null ? walked - 1 : begun + walked;
      const owed = spent + (inside ? (spellOver(rooms[end - 1]!)?.out ?? Infinity) : 1);
      const circles =
        lap.length > 0 && lap.every((stop) => spellOver(stop)?.spell === passage.spell);
      found.push({
        ...corridor,
        ends: corridor.ends && !inside,
        at,
        walked,
        outlasts: circles || owed > (corridor.ticks ?? 0)
      });
    }
    at = end;
  }
  return found;
}

/** `passagesThrough` for a route's steps. */
export function passagesOn(steps: readonly RouteStep[], spellOver: SpellOver): WalkedPassage[] {
  const rooms = steps.map((step) => step.to);
  return passagesThrough(steps[0]?.from ?? null, rooms, spellOver);
}

/** What this wearer can put on of a passage's stoppers. A figure nobody has read refuses nothing (`equipBlock`). */
export function wearableStoppers(
  corridor: Corridor,
  item: (id: number) => WorldItem | undefined,
  wearer: Wearer
): readonly PassageStopper[] {
  return (corridor.stoppers ?? []).filter((stopper) => {
    const row = item(stopper.id);
    return row !== undefined && equipBlock(row, wearer) === null;
  });
}

/**
 * The passages on a route as its hazards. One the pack stops is left out, as a
 * room's spell is. `needs` is what stops one the walk outlasts: worn, or the
 * character dies there. A passage walked out of in time wants nothing.
 */
export function passageHazards(
  steps: readonly RouteStep[],
  spellOver: SpellOver,
  held: readonly number[] | undefined,
  wearable: (corridor: Corridor) => readonly PassageStopper[]
): RouteHazard[] {
  return passagesOn(steps, spellOver).flatMap((passage): RouteHazard[] => {
    const usable = wearable(passage);
    if (usable.some((item) => held?.includes(item.id) === true)) return [];
    const landing = steps[passage.at]!;
    return [
      {
        id: passage.spell,
        spell: passage.name,
        rooms: passage.walked,
        share: null,
        unread: false,
        summons: false,
        relocates: false,
        needs: passage.outlasts ? usable.map(({ id, name }) => ({ id, name })) : [],
        needsSpell: [],
        ...(passage.outlasts ? { first: { room: landing.to, name: landing.name } } : {}),
        corridor: {
          ends: passage.ends,
          ...(passage.outlasts ? { outlasts: true as const } : {}),
          ...(passage.ticks === undefined ? {} : { ticks: passage.ticks }),
          ...(passage.then === undefined ? {} : { then: passage.then })
        }
      }
    ];
  });
}

/** What `passageAt` reads of the realm. */
export interface PassageRooms {
  spellOver: SpellOver;
  byId(room: RoomId): WorldRoom | undefined;
  portalsFrom(room: RoomId): readonly PortalExit[];
}

/** The passage a room is under, or one a way out of it leads into; null where there is neither. */
export function passageAt(world: PassageRooms, room: RoomId): Corridor | null {
  const over = world.spellOver(room);
  if (over !== null) return over;
  for (const way of [...(world.byId(room)?.exits ?? []), ...world.portalsFrom(room)]) {
    if (way.requirement?.corridor !== undefined) return way.requirement.corridor;
  }
  return null;
}

/** Whether one of a passage's stoppers is worn: carried in the pack, it stops nothing. */
export function stopperWorn(
  corridor: Corridor,
  items: ReadonlyArray<{ name: string; equipped: boolean }>
): boolean {
  return (corridor.stoppers ?? []).some((stopper) =>
    items.some(
      (item) => item.equipped && nameAnswersTo(bareName(item.name), bareName(stopper.name))
    )
  );
}
