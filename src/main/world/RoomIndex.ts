/**
 * What the router reads of a realm: its rooms, the edges beside the exit
 * table, and the few catalogue lookups a price or a sentence on a route needs.
 *
 * Beneath both sides — `Router` reads it, and `WorldGraph` composes it from its
 * own tables and the `Catalogue`'s rows (todo 711) — so the router imports
 * neither. See `mudengine-world` › `parts/routing.md`.
 */
import type {
  Landing,
  PassageRoom,
  RemoteLever,
  Requirement,
  RoomId,
  RouteInvocation,
  SpellHazard,
  WorldItem,
  WorldRoom,
  WorldSpell
} from '../../shared/world';
import type { SpellWard } from '../../shared/spellWard';
import type { Wearer } from '../../shared/gear';
import type { GateFacts } from '../../shared/gates';
import type { WearerRows } from './wearer';

/**
 * A room-script teleport the router may walk — `dive pool`, `go vortex`.
 *
 * Shaped like a `WorldExit` so the A* relaxes both through one loop, with the
 * one honest difference stated in the type: it has no compass direction,
 * because the realm moves the character by coordinates rather than through an
 * exit, and a fabricated direction would be resolved against an exit that
 * does not exist. The requirement carries the phrase in `commands` (so the
 * route step's command is the phrase, exactly as a `Text:` exit's is) and the
 * level gate when the script states one.
 */
export interface PortalExit {
  direction: 'portal';
  map: number;
  room: number;
  requirement: Requirement;
}

export interface RoomIndex {
  /** Every room, by `map/room`. The router holds the table: it reads it on every edge. */
  readonly roomsById: ReadonlyMap<RoomId, WorldRoom>;
  /** The room-script teleports and room-bound item landings, by the room offering them. */
  readonly portalsByRoom: ReadonlyMap<RoomId, readonly PortalExit[]>;
  /** What each item edge spends, keyed by the edge: `RouteStep.invoke` less where. */
  readonly spendsByEdge: ReadonlyMap<PortalExit, Omit<RouteInvocation, 'at'>>;
  /** The items that teleport from wherever the character stands, as edges. */
  itemLandings(): ReadonlyArray<PortalExit>;
  /** Every lever that opens this step, wherever it is (todo 837). */
  leversFor(room: RoomId, direction: string): readonly RemoteLever[];
  /** What a room's own spell does to whoever stands in it, for this character and what is worn. */
  hazardOf(room: WorldRoom, who?: GateFacts | null, ward?: SpellWard): SpellHazard | null;
  /** The passage a room is under (`WorldGraph.spellOver`), for a walk that stops inside one. */
  spellOver(room: RoomId): PassageRoom | null;
  /** Who these row ids are to the equip check, with the class row's own limits (`wearerByRow`). */
  wearer(who: WearerRows): Wearer;
  item(id: number): WorldItem | undefined;
  /** The items whose use casts this spell: a ward the pack carries (`Traveller.usesWards`). */
  itemsCasting(spell: number): readonly WorldItem[];
  spellById(id: number): WorldSpell | null;
  byId(id: RoomId): WorldRoom | undefined;
  landingCount(landing: Landing): number;
  namedClasses(): Record<number, string>;
  namedRaces(): Record<number, string>;
}
