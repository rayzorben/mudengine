/**
 * The exits the player chose to walk round to reach one room, because a party
 * member lacks the item they ask of everyone (`PartyKeys`, the user,
 * 2026-12-10). Tied to the destination, as the choice to cross a kept-out
 * way is (`Travel.crossing`): a fight's redraw, a resume or a lost connection
 * plans the way round again, and arriving, a Stop or a route to another room
 * ends it. `mudengine-automation` › `parts/remotes.md`.
 */
import type { WayLeftOut } from '../automation/walk/ports';
import { edgeKey, type RoomId, type Route } from '../../shared/world';

export class GoingRound {
  private chosen: { to: RoomId; ways: readonly WayLeftOut[] } | null = null;

  /** The exits walked round on the way to `to`; none for any other room. */
  for(to: RoomId): readonly WayLeftOut[] {
    return this.chosen?.to === to ? this.chosen.ways : [];
  }

  /** More exits to walk round on the way to `to`, beside any already chosen for it. */
  add(to: RoomId, ways: readonly WayLeftOut[]): void {
    const more = ways.map(({ from, direction }) => ({ from, direction }));
    this.chosen = { to, ways: [...this.for(to), ...more] };
  }

  /** Whether `way` takes an exit walked round on the way to where it ends. */
  crosses(way: Pick<Route, 'steps'>): boolean {
    const to = way.steps.at(-1)?.to;
    if (to === undefined) return false;
    const round = new Set(this.for(to).map((left) => edgeKey(left.from, left.direction)));
    return way.steps.some((step) => round.has(edgeKey(step.from, step.direction)));
  }

  /** A route to `to` was started: the choice stands for that room and no other. */
  keepFor(to: RoomId | undefined): void {
    if (this.chosen?.to !== to) this.chosen = null;
  }

  clear(): void {
    this.chosen = null;
  }
}
