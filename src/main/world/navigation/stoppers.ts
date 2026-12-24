/**
 * What a room's own spell wants carried, for a walk and for whoever walks it
 * (todo 20261021-1200-01): the Silver River's `river damage` is stopped by a
 * log raft, a wooden skiff, a silverbark canoe or a river punt, and a
 * character without one takes fifteen hit points a tick. One reading for the
 * area search's walls, the walk's refusal, the rest refusal and the party's
 * question. `mudengine-world` › `parts/routing.md`.
 */
import {
  hazardAvoided,
  hazardCarried,
  hazardStoppers,
  landingRooms,
  type RoomId,
  type RouteHazard,
  type RouteStep,
  type SpellHazard
} from '../../../shared/world';

/** A room spell on a way that an item stops, with the items that stop it. */
export interface WayStopper {
  spell: number;
  /** The realm's name for the spell: `river damage`. */
  name: string;
  /** The items that stop it, in the realm's order, each named. */
  items: Array<{ id: number; name: string }>;
  /**
   * The items whose use casts a ward against it, for this character alone:
   * its own `Wards` uses one before the step in, and nothing here knows
   * whether a member's does, so a member is never asked for one. Absent is none.
   */
  ownItems?: Array<{ id: number; name: string }>;
}

/** What the realm says of one room's spell. */
export interface RoomSpell {
  id: number;
  name: string;
  hazard: SpellHazard;
}

export interface StopperRealm {
  /** The room's own spell and what it does to this character, or null where it casts nothing read. */
  roomSpell(room: RoomId): RoomSpell | null;
  itemName(item: number): string | undefined;
  /**
   * The items whose use casts this spell, where `Wards` uses one before the
   * step into its room (`Wards.using`); none where it does not.
   */
  itemsCasting(spell: number): readonly { id: number }[];
}

/**
 * The rooms these steps go through whose spells the way must reckon with: each
 * step's own, and for a draw the rooms it lands in where all of them cast one
 * spell, since its `to` is the destination and not the room reached. Read off
 * `to` alone, the Bridge's `jump west` into the Silver River named no river
 * room, and no raft was asked for (Cretin, 2026-12-24). A draw that may land
 * clear of the spell names none: the obsidian talisman's lands anywhere in a
 * labyrinth, and asked for what stops its worst room no way led in.
 */
export function roomsEntered(
  steps: ReadonlyArray<Pick<RouteStep, 'to' | 'scatter'>>,
  spellOf: (room: RoomId) => number | undefined
): RoomId[] {
  return steps.flatMap((step) => {
    if (step.scatter === undefined) return [step.to];
    const rooms = landingRooms(step.scatter.landing);
    return new Set(rooms.map(spellOf)).size === 1 ? rooms : [];
  });
}

/**
 * Whether a room's spell hurts: the realm states a figure a tick for it. A
 * chain with no figure is priced, never refused or walled (Paradigm's desert,
 * 936 rooms the Dao Lord quest crosses), and so is one that only summons or
 * moves. The one test every reader here makes.
 */
export function hurts(hazard: Pick<SpellHazard, 'damage'>): boolean {
  return hazard.damage !== undefined && hazard.damage > 0;
}

/**
 * A room spell on a way that hurts (`hurts`), or a timed passage the walk
 * outlasts, that an item the pack lacks stops.
 */
export function hurtsWithout(hazard: RouteHazard): boolean {
  if (hazard.needs.length === 0) return false;
  return hazard.corridor === undefined ? hurts(hazard) : hazard.corridor.outlasts === true;
}

/** A timed passage the walk outlasts with nothing this character can wear to stop it. */
export function killsOnTheWay(hazard: RouteHazard): boolean {
  return hazard.corridor?.outlasts === true && hazard.needs.length === 0;
}

/**
 * The room spells along these rooms that hurt and an item stops, folded per
 * spell in the order first met, whatever the pack holds: a leader carrying a
 * raft still has a party to ask. A spell no item stops, named or by a ward
 * this character uses, is left out.
 */
export function stoppersAlong(rooms: Iterable<RoomId>, realm: StopperRealm): WayStopper[] {
  const found = new Map<number, WayStopper>();
  for (const room of rooms) {
    const spell = realm.roomSpell(room);
    if (spell === null || found.has(spell.id) || !hurts(spell.hazard)) continue;
    // What takes its damage off: the rest is priced, never refused (`hurts`).
    const named = (ids: readonly number[]): Array<{ id: number; name: string }> =>
      [...new Set(ids)].flatMap((id) => {
        const name = realm.itemName(id);
        return name === undefined ? [] : [{ id, name }];
      });
    const items = named(hazardStoppers(spell.hazard, 'fails', 'damage'));
    // And the items whose use casts a spell it names: the desert's waterskin
    // beside its sunstone wristband, which nobody sells (Soul, 2026-11-30).
    const own = named(
      hazardStoppers(spell.hazard, 'wards', 'damage').flatMap((ward) =>
        realm.itemsCasting(ward).map((item) => item.id)
      )
    ).filter((item) => !items.some((each) => each.id === item.id));
    if (items.length === 0 && own.length === 0) continue;
    found.set(spell.id, {
      spell: spell.id,
      name: spell.name,
      items,
      ...(own.length === 0 ? {} : { ownItems: own })
    });
  }
  return [...found.values()];
}

/**
 * Whether a room's spell hurts a character carrying `carrying` with the wards
 * `spellsUp` stated up (`hurts`, and nothing carried or up stops it). An
 * unlisted pack stops nothing.
 */
export function hurtsUnstopped(
  hazard: SpellHazard,
  carrying: readonly number[] | null,
  spellsUp: readonly number[]
): boolean {
  const pack = carrying ?? undefined;
  return hurts(hazardCarried(hazard, pack, spellsUp)) && !hazardAvoided(hazard, pack, spellsUp);
}

/** The items that stop a spell, and this character's own wards' beside them, as any reader holds them. */
export interface StoppingItems {
  readonly items: ReadonlyArray<{ id: number; name: string }>;
  readonly ownItems?: ReadonlyArray<{ id: number; name: string }>;
}

/** What stops the spell for this character: the items, then its own wards' (`ownItems`). */
export function ownStoppers(stopper: StoppingItems): Array<{ id: number; name: string }> {
  return [...stopper.items, ...(stopper.ownItems ?? [])];
}

/** Whether this character's pack stops this stopper's spell; an unlisted pack does not. */
export function stopperHeld(stopper: StoppingItems, carrying: readonly number[] | null): boolean {
  return carrying !== null && ownStoppers(stopper).some((item) => carrying.includes(item.id));
}
