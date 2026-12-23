/**
 * What the player chose to walk round on a journey. The exits, to reach one
 * room, because a party member lacks the item they ask of everyone
 * (`PartyKeys`, the user, 2026-12-10). Tied to the destination: a fight's
 * redraw, a resume or a lost connection plans the way round again, and
 * arriving, a Stop or a route to another room ends it.
 * `mudengine-automation` › `parts/remotes.md`.
 *
 * And the portals: a route the player started says only its own portal
 * phrases, and every replan of it keeps to them (issue 26: the way round
 * the vortex, after a lever, was planned again through it). They outlast a
 * Stop, for Play, and end on arriving, a death or leaving the realm.
 */
import type { WayLeftOut } from '../automation/walk/ports';
import { edgeKey, type RoomId, type Route } from '../../shared/world';
import { portalsWentRound } from './chosenPortals';

export class GoingRound {
  private chosen: { to: RoomId; ways: readonly WayLeftOut[] } | null = null;
  /** The portal phrases (`phraseKey`) of the route the player started; null with none started. */
  private said: ReadonlySet<string> | null = null;
  /** The portal phrases of a route asked for and not yet started (`offer`). */
  private offered: ReadonlySet<string> | null = null;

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

  /**
   * A route asked for says these portal phrases. They hold once it starts
   * (`started`); until then the walk under way keeps its own, so a route
   * refused leaves it alone (`refused`).
   */
  offer(phrases: ReadonlySet<string>): void {
    this.offered = phrases;
  }

  /** The route offered started: its portals are the only ones its replans say. */
  started(): void {
    if (this.offered === null) return;
    this.said = this.offered;
    this.offered = null;
  }

  /** The route offered was refused. */
  refused(): void {
    this.offered = null;
  }

  /**
   * Of these portal phrases, the ones the player's route went round: the one
   * offered while an errand holds it, else the one started; none with neither.
   */
  wentRound(phrases: ReadonlySet<string>): Set<string> {
    const said = this.offered ?? this.said;
    return said === null ? new Set() : portalsWentRound(said, phrases);
  }

  /**
   * The exits go and the portals stay: the item is fetched rather than walked
   * round, or the walk is stopped and Play plans the same journey again.
   */
  dropExits(): void {
    this.chosen = null;
    // A route offered and held for an errand is let go with it; Play offers again.
    this.offered = null;
  }

  clear(): void {
    this.chosen = null;
    this.said = null;
    this.offered = null;
  }
}
