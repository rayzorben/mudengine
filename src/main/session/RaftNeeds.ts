/**
 * What a raft is and whether the way ahead needs one, for `RaftDrop`. A raft
 * is a carried item that takes `stealth.heavyLoss` or more off Stealth and
 * stops a room's spell that hurts: the log raft, the skiff, the canoe and the
 * punt, never the wooden ladder. Every way is planned as if it were gone, so
 * a lap that takes the river only because a raft makes it free does not need
 * one. It stays where the lap goes through its water, and where no dry way
 * leads from here to a shop selling another (the river's Sandbar). Unknown
 * keeps it. `mudengine-automation` › `parts/gear.md`.
 */
import { nextTurn } from '../app/nextTurn';
import { tuning } from '../app/tuning';
import type { CarriedRaft, RaftKept, RaftReads, WayAhead } from '../automation/RaftDrop';
import { hurts, roomsEntered } from '../world/navigation/stoppers';
import type { WorldGraph } from '../world/WorldGraph';
import { packRows, type CharacterState, type Inventory } from '../../shared/character';
import { bareName } from '../../shared/items';
import { keptByParts } from '../../shared/keptByParts';
import { takesHeavyStealth } from '../../shared/stealthLoss';
import type { WalkKind } from '../../shared/walk';
import {
  hazardStoppers,
  roomAddress,
  type RoomId,
  type Route,
  type RouteStep
} from '../../shared/world';
import type { Errands } from './Errands';
import type { LegWorker } from './LegReads';
import type { RoomHazards } from './RoomHazards';

export interface RaftNeedsParts {
  world: Pick<WorldGraph, 'byId' | 'item' | 'spellById' | 'everyRoom' | 'itemSources'> | undefined;
  errands: Pick<Errands, 'legForState'>;
  /** The party's reading, as a lap's outfit takes it, so no raft is dropped that the start buys again. */
  hazards: Pick<RoomHazards, 'partyStoppersAlong'>;
  /** Plans a way that takes long off this thread; absent, such a way is unread. */
  worker?: LegWorker;
}

export class RaftNeeds implements RaftReads {
  /** Every item that stops a room spell that hurts, read off the realm once. */
  private stopping: ReadonlySet<number> | null = null;

  constructor(private readonly parts: RaftNeedsParts) {}

  rafts(state: CharacterState): readonly CarriedRaft[] {
    return this.carried(state.inventory);
  }

  /** Kept while the inventory is the same, since it is asked on every status line. */
  private readonly carried = keptByParts(1, (inventory: Inventory): readonly CarriedRaft[] => {
    const world = this.parts.world;
    if (world === undefined) return [];
    const heavyAt = tuning().stealth.heavyLoss;
    return [...new Set(packRows(inventory) ?? [])].flatMap((id) => {
      const row = world.item(id);
      if (row === undefined || !takesHeavyStealth(row, heavyAt) || !this.stoppers().has(id))
        return [];
      const copies = inventory.items.filter((item) => !item.equipped && isRaft(item, row));
      return copies.length === 0 ? [] : [{ id, name: row.name, copies: copies.length }];
    });
  });

  protects(raft: CarriedRaft, rooms: readonly RoomId[]): boolean {
    return this.parts.hazards
      .partyStoppersAlong(rooms)
      .some((spell) => spell.items.some((item) => item.id === raft.id));
  }

  onTheWay(raft: CarriedRaft, steps: readonly RouteStep[]): boolean {
    return steps.length > 0 && this.protects(raft, this.roomsOn(steps));
  }

  async judge(raft: CarriedRaft, state: CharacterState, ahead: WayAhead): Promise<RaftKept | null> {
    const world = this.parts.world;
    const here = roomAddress(state.room);
    if (world === undefined || here === null) return 'unread';
    if (this.protects(raft, [here]) || this.onTheWay(raft, ahead.steps)) return 'way';
    const without = withoutRaft(state, raft);
    if (ahead.lap !== null) {
      const lap = ahead.lap();
      if (lap === null) return 'unread';
      const { joins, rooms } = lap;
      // Before the loop is reached, from here: the start outfits everyone for that way (`lapSteps`).
      const round = ahead.onLap ? rooms : [here, ...rooms];
      const legs = round.slice(1).map((to, at) => ({ from: round[at]!, to, kind: 'lap' as const }));
      for (const { from, to, kind } of [
        ...legs,
        { from: here, to: joins, kind: 'join' as const }
      ]) {
        // A turn between legs: a long lap's plans never run as one hold of the thread.
        await nextTurn();
        const way = await this.way(without, from, to, kind);
        // A way refused for what it wants fetched first is walked once it is fetched (`Route.unlocks`).
        const steps = way?.blocked === true ? way.unlocks?.steps : way?.steps;
        if (steps === undefined) return 'unread';
        if (this.onTheWay(raft, steps)) return 'lap';
      }
    }
    const shops = world
      .itemSources(raft.id)
      .flatMap((source) => (source.kind === 'buy' ? [source.room] : []));
    if (shops.length === 0) return 'noShop';
    let read = false;
    for (const shop of shops) {
      const back = await this.way(without, here, shop, 'walk');
      if (back === null) continue;
      // Walkable with what is held now: the way off the Sandbar wants a king crab claw first.
      if (!back.blocked && !this.onTheWay(raft, back.steps)) return null;
      read = true;
    }
    return read ? 'noWayBack' : 'unread';
  }

  /** The way between two rooms for a character without the raft; null where it was not planned. */
  private async way(
    state: CharacterState,
    from: RoomId,
    to: RoomId,
    kind: WalkKind
  ): Promise<Pick<Route, 'steps' | 'blocked' | 'unlocks'> | null> {
    if (from === to) return { steps: [], blocked: false };
    const ms = tuning().world.routeReadMainMs;
    const leg = this.parts.errands.legForState(state, from, to, kind, ms);
    if (leg === null || 'steps' in leg) return leg;
    const planned = await this.parts.worker?.plan(leg);
    // At quit nothing is planned, and an empty route is no answer.
    return planned === null || planned === undefined || planned.on === 'closing'
      ? null
      : planned.answer.route;
  }

  private roomsOn(steps: readonly RouteStep[]): RoomId[] {
    return roomsEntered(steps, (room) => this.parts.world?.byId(room)?.spell);
  }

  private stoppers(): ReadonlySet<number> {
    if (this.stopping !== null) return this.stopping;
    const world = this.parts.world;
    const spells = new Set<number>();
    for (const room of world?.everyRoom() ?? [])
      if (room.spell !== undefined) spells.add(room.spell);
    const found = new Set<number>();
    for (const id of spells) {
      const hazard = world?.spellById(id)?.hazard;
      if (hazard === undefined || !hurts(hazard)) continue;
      for (const item of hazardStoppers(hazard, 'fails', 'damage')) found.add(item);
    }
    this.stopping = found;
    return found;
  }
}

function isRaft(item: { name: string }, row: { name: string }): boolean {
  return bareName(item.name) === bareName(row.name);
}

/** The character with none of this raft in the inventory. */
function withoutRaft(state: CharacterState, raft: CarriedRaft): CharacterState {
  const { items, rows } = state.inventory;
  return {
    ...state,
    inventory: {
      ...state.inventory,
      items: items.filter((item) => !isRaft(item, raft)),
      rows: rows.filter((id) => id !== raft.id)
    }
  };
}
