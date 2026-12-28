/**
 * The way the player chose, and how far along it the character has come
 * (issue 26). Every replan of a walk the player chose rejoins that way at its
 * room nearest ahead (`nearestAhead`), so a lever, a shop, a fight, a lost
 * connection or a Stop never trades it for a way the player did not pick.
 * Only an item that came into the pack since the choice may change it: a
 * shorter way that item opens, which the chosen way did not already count on.
 * A way that cannot be joined stops the walk, said. Set by a press, kept
 * across a Stop for Play, ended by arriving, another press, a death or
 * leaving the realm. `mudengine-automation` › `parts/walking.md`.
 */
import { t } from '../app/i18n';
import { packRows, type CharacterState } from '../../shared/character';
import type { DecisionKind } from '../../shared/decisionSettings';
import type { PortalsShut } from '../../shared/portalsShut';
import {
  edgeKey,
  roomAddress,
  walkable,
  type RoomId,
  type Route,
  type RouteStep
} from '../../shared/world';
import { stoppedAs } from '../../shared/stopShort';
import { roomsAhead } from '../world/navigation/rejoin';
import type { WayLeftOut } from '../automation/walk/ports';

export interface ChosenRouteParts {
  /**
   * The room of `ahead` nearest from where the character stands, and its step,
   * round the portals the way goes around (`Errands.nearestAhead`).
   */
  nearestAhead(
    ahead: ReadonlyMap<RoomId, number>,
    shut?: PortalsShut
  ): { room: RoomId; at: number } | null;
  /** The exits the realm has refused this character (`Traveller.refused`), by `edgeKey`. */
  refused(): ReadonlySet<string>;
  /** The items `steps` ask for at an exit or against a room's spell (`itemsDemanded`, `stoppersAlong`). */
  uses(steps: readonly RouteStep[]): ReadonlySet<number>;
  /** Of those, the ones each member of a led party needs for itself; none walking alone. */
  everyone(steps: readonly RouteStep[]): ReadonlySet<number>;
  /** The room portals `steps` say (`Errands.portalsOf`). */
  portalsOf(steps: readonly RouteStep[]): ReadonlySet<string>;
  itemName(item: number): string | undefined;
  notice(message: string, decision: DecisionKind): void;
}

/** A choice as `saved` hands it back, opaque to its holder. */
export type ChosenMark = Readonly<Chosen> | null;

export interface Chosen {
  route: Route;
  /** The first step not yet walked. */
  next: number;
  /** The room the character last stood in, placed. */
  last: RoomId | null;
  /** The pack as listed when it was chosen; null until a listing is read. */
  pack: readonly number[] | null;
  /** The rooms a walk on it ends in: its last, and where a join stopped short of its room (todo 157). */
  ends: readonly RoomId[];
}

export class ChosenRoute {
  private chosen: Chosen | null = null;

  constructor(private readonly parts: ChosenRouteParts) {}

  /** The player chose `route`, standing as `state` stands. */
  choose(route: Route, state: CharacterState): void {
    const end = route.steps.at(-1)?.to;
    this.chosen = {
      route,
      next: 0,
      last: roomAddress(state.room),
      pack: packRows(state.inventory),
      ends: end === undefined ? [] : [end]
    };
  }

  /** What is chosen now, to `restore` where the press that replaced it is refused. */
  saved(): ChosenMark {
    return this.chosen === null ? null : { ...this.chosen };
  }

  restore(saved: ChosenMark): void {
    this.chosen = saved === null ? null : { ...saved };
  }

  /** Whether a way to `to` is chosen. */
  isTo(to: RoomId): boolean {
    return this.chosen?.ends.includes(to) === true;
  }

  clear(): void {
    this.chosen = null;
  }

  /**
   * Each state: how far along the way the character has come. A room of the
   * way ahead is reached, and a draw it stood at is taken once it has left
   * that room, wherever the realm put it, so a join never walks back to draw
   * again. The pack is read at the first listing where the choice had none.
   */
  observe(state: CharacterState): void {
    const chosen = this.chosen;
    if (chosen === null) return;
    if (chosen.pack === null) chosen.pack = packRows(state.inventory);
    const here = roomAddress(state.room);
    if (here === null || here === chosen.last) return;
    chosen.next = progressed(chosen.route.steps, chosen.next, chosen.last, here);
    chosen.last = here;
  }

  /**
   * The rest of the chosen way to `to` from where `state` stands, `planned`
   * planning a walk from here round the portals the way goes around: joined
   * again at its nearest room ahead, or the shorter way an item new since the
   * choice opens. `left` are ways this replan may not take (a chance that
   * keeps failing). Null where no way to `to` is chosen; why, where the chosen
   * way cannot be walked on from here.
   */
  planOn(
    to: RoomId,
    state: CharacterState,
    planned: (room: RoomId, shut?: PortalsShut) => Route | string,
    left: readonly WayLeftOut[] = []
  ): Route | string | null {
    if (!this.isTo(to)) return null;
    this.observe(state);
    const chosen = this.chosen!;
    // A route the router refused is refused still, with its own reason: a join never walks a wall.
    if (chosen.route.blocked) return chosen.route.reason ?? t('automation.walk.refusalNoRoute');
    const plan = (room: RoomId): Route | string => planned(room, chosen.route.portalsShut);
    const on = this.joined(chosen, state, plan, left);
    if (typeof on === 'string') return t('session.walk.chosenNoWay', { reason: on });
    const shorter = this.opened(chosen, on, state, () => plan(destinationOf(chosen.route)!));
    if (shorter !== null) return shorter;
    const end = on.steps.at(-1)?.to;
    if (end !== undefined && !chosen.ends.includes(end)) chosen.ends = [...chosen.ends, end];
    return on;
  }

  /** The chosen way from its nearest room ahead, the walk there first; why where it cannot be. */
  private joined(
    chosen: Chosen,
    state: CharacterState,
    plan: (room: RoomId) => Route | string,
    left: readonly WayLeftOut[]
  ): Route | string {
    const { steps, portalsShut } = chosen.route;
    const join = this.parts.nearestAhead(roomsAhead(steps, chosen.next), portalsShut);
    if (join === null) return t('session.walk.chosenUnreached');
    const tail = chosen.route.steps.slice(join.at);
    const refused = this.parts.refused();
    const out = new Set(left.map((way) => edgeKey(way.from, way.direction)));
    for (const step of tail) {
      const key = edgeKey(step.from, step.direction);
      const words = { command: step.command, room: step.name };
      if (refused.has(key)) return t('session.walk.chosenRefused', words);
      if (out.has(key)) return t('session.walk.chosenLeftOut', words);
    }
    if (join.room === roomAddress(state.room)) return withSteps(chosen.route, tail, null);
    const leg = plan(join.room);
    if (typeof leg === 'string') return leg;
    if (leg.blocked) return leg.reason ?? t('automation.walk.refusalNoRoute');
    const name = leg.steps.at(-1)?.name ?? join.room;
    this.parts.notice(
      t('session.walk.chosenRejoined', { room: name, steps: leg.steps.length }),
      'walk-chosen-way'
    );
    return withSteps(chosen.route, tail, leg);
  }

  /**
   * The way planned afresh, where it is shorter than `on`, the chosen way
   * joined, and an item that came into the pack since the choice opens it:
   * an item the chosen way already asked for opened nothing new. Not where a
   * member of the party needs the item too, since nothing here knows who
   * carries one. Chosen in its place and said; null otherwise.
   */
  private opened(
    chosen: Chosen,
    on: Route,
    state: CharacterState,
    fresh: () => Route | string
  ): Route | null {
    const now = packRows(state.inventory);
    const before = chosen.pack;
    if (now === null || before === null) return null;
    const counted = this.parts.uses(chosen.route.steps);
    const added = now.filter((item) => !before.includes(item) && !counted.has(item));
    if (added.length === 0) return null;
    const planned = fresh();
    if (typeof planned === 'string' || !walkable(planned)) return null;
    const way = stoppedAs(planned, chosen.route.stopsBefore);
    if (way.steps.length >= on.steps.length) return null;
    const uses = this.parts.uses(way.steps);
    const opens = added.filter((item) => uses.has(item));
    const everyone = this.parts.everyone(way.steps);
    if (opens.length === 0 || opens.some((item) => everyone.has(item))) return null;
    this.say(opens[0]!, way, on.steps.length);
    this.choose(way, state);
    return way;
  }

  private say(item: number, way: Route, was: number): void {
    const portals = [...this.parts.portalsOf(way.steps)];
    const words = {
      item: this.parts.itemName(item) ?? String(item),
      destination: way.steps.at(-1)?.name ?? '',
      steps: way.steps.length,
      was,
      phraseList: portals.map((phrase) => `"${phrase}"`).join(', ')
    };
    this.parts.notice(
      portals.length === 0
        ? t('session.walk.chosenShortcut', words)
        : t('session.walk.chosenShortcutBy', words),
      'walk-chosen-way'
    );
  }
}

/** Where `route` ends; null for no steps. */
function destinationOf(route: Route): RoomId | null {
  return route.steps.at(-1)?.to ?? null;
}

/**
 * The first step of `steps` not yet walked, for a character that stood in
 * `last` and stands in `here`, `next` being the first before: a draw left is
 * taken, then the first room of the way ahead it stands in, or the end.
 */
export function progressed(
  steps: readonly RouteStep[],
  next: number,
  last: RoomId | null,
  here: RoomId
): number {
  const step = steps[next];
  const drawn = step !== undefined && step.scatter !== undefined && last === step.from;
  const from = drawn ? next + 1 : next;
  for (let at = from; at < steps.length; at += 1) if (steps[at]!.from === here) return at;
  return steps.at(-1)?.to === here ? steps.length : from;
}

/**
 * `route` walked from `tail`, the walk `leg` there first, its fights with the
 * way's. Not offered a key bought for a shorter way (`keysAhead`): that was
 * the press's to decide, and a join walks the way chosen. A route that stops
 * before a room (todo 157) stops before it from whichever side the join
 * comes, never walking into it.
 */
function withSteps(route: Route, tail: readonly RouteStep[], leg: Route | null): Route {
  const share = route.steps.length === 0 ? 0 : (route.cost * tail.length) / route.steps.length;
  const { keysAhead: _pressed, ...chosen } = route;
  const joined = {
    ...chosen,
    steps: [...(leg?.steps ?? []), ...tail],
    cost: (leg?.cost ?? 0) + share,
    fights: [...(leg?.fights ?? []), ...(chosen.fights ?? [])]
  };
  return stoppedAs(joined, route.stopsBefore);
}
