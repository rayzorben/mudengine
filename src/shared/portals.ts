/**
 * Asking before a way goes through a room portal (issue 29: a player kept
 * walking into the vortex without seeing it on the way). A character asks
 * about a vortex and the portals into or out of the Negative Power Plane, and
 * no other portal (`movement.askPortals`, on), except the ones it has said it
 * goes through without asking (`movement.portalsWithoutAsking`). The
 * route panel lays the question on each way; main walks no pressed way
 * through a portal it asks about unless the press agreed to it. See
 * `mudengine-ui` › `parts/map.md`, *A way through a portal is agreed to*.
 */
import { isRecord } from './values';
import { asRoomReference, phraseKey, type RoomId, type Route, type RouteStep } from './world';

/** The step fields a portal is read from. */
type PortalStep = Pick<RouteStep, 'direction' | 'command' | 'invoke' | 'from' | 'name'>;

/** A room portal on a way: where it is said, what is said, and where it lands. */
export interface RoutePortal {
  /** The room it is said in. */
  room: RoomId;
  /** What is typed, as the server compares it (`phraseKey`). */
  say: string;
  /** The room it lands in, by name. */
  lands: string;
  /** Its step on the way, from 0. */
  step: number;
}

/** One portal as a single word, for a set and for the press's agreement (`Route.portalsAgreed`). */
export function portalKey(portal: Pick<RoutePortal, 'room' | 'say'>): string {
  return `${portal.room} ${portal.say}`;
}

/**
 * The room portals `steps` go through, in order: an item's use and a `towns`
 * command are portal steps too, and neither is a portal in the room.
 */
export function portalsAlong(
  steps: readonly PortalStep[],
  towns: ReadonlySet<string>
): RoutePortal[] {
  return steps.flatMap((step, index) => {
    if (step.direction !== 'portal' || step.invoke !== undefined) return [];
    const said = phraseKey(step.command);
    return said !== '' && !towns.has(said)
      ? [{ room: step.from, say: said, lands: step.name, step: index }]
      : [];
  });
}

/** The phrases (`phraseKey`) of the room portals `steps` say, such as `go vortex` (`portalsAlong`). */
export function portalPhrasesOf(
  steps: readonly PortalStep[],
  towns: ReadonlySet<string>
): Set<string> {
  return new Set(portalsAlong(steps, towns).map((portal) => portal.say));
}

/** A portal a character goes through without being asked: a way's portal without its step. */
export type PortalPass = Omit<RoutePortal, 'step'>;

/** The passes out of a raw list: a row with a room, a phrase and a landing; anything else dropped, one row per portal. */
export function portalPasses(value: unknown): PortalPass[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((row) => {
    if (!isRecord(row)) return [];
    const { room, say, lands } = row;
    if (typeof room !== 'string' || asRoomReference(room) === null) return [];
    if (typeof say !== 'string' || phraseKey(say) === '') return [];
    const pass = { room, say: phraseKey(say), lands: typeof lands === 'string' ? lands : '' };
    const key = portalKey(pass);
    if (seen.has(key)) return [];
    seen.add(key);
    return [pass];
  });
}

/** What a character asks by: the switch and its passes (`MovementChoices`). */
export interface PortalAsking {
  askPortals: boolean;
  portalsWithoutAsking: readonly PortalPass[];
}

/**
 * The room portals `steps` go through that this character asks about; `towns`
 * are its realm's `sys go` words, and `startName` the name of the room the
 * steps leave first, which no step carries.
 */
export function portalsToAsk(
  steps: readonly PortalStep[],
  asking: PortalAsking,
  towns: ReadonlySet<string>,
  startName: string | undefined
): RoutePortal[] {
  if (!asking.askPortals) return [];
  const passed = new Set(asking.portalsWithoutAsking.map(portalKey));
  const saidIn = (step: number): string | undefined =>
    step === 0 ? startName : steps[step - 1]?.name;
  return portalsAlong(steps, towns).filter(
    (portal) => isVortexOrPlane(portal, saidIn(portal.step)) && !passed.has(portalKey(portal))
  );
}

/** What the vortex says (`go vortex`), and the room name the Negative Power Plane's rooms carry in both shipped realms. */
const VORTEX_WORD = 'vortex';
const NEGATIVE_PLANE = 'negative power plane';

/**
 * Whether a portal is one a player is asked about (Ray, 2026-12-23: "ONLY
 * VORTEX AND NPP PORTALS"): it says `vortex`, or it is said in or lands in the
 * Negative Power Plane. `saidIn` is the name of the room it is said in, where
 * the way knows it. A hole, a ship or a town's `sys go` is never asked about.
 */
function isVortexOrPlane(portal: RoutePortal, saidIn: string | undefined): boolean {
  // Room names, compared as a typed phrase is: trimmed, case ignored.
  const plane = (name: string | undefined): boolean =>
    name !== undefined && phraseKey(name) === NEGATIVE_PLANE;
  return portal.say.includes(VORTEX_WORD) || plane(portal.lands) || plane(saidIn);
}

/** The portals of `route` this character asks about that its press did not agree to (`Route.portalsAgreed`). */
export function portalsUnagreed(
  route: Route,
  asking: PortalAsking,
  towns: ReadonlySet<string>,
  startName: string | undefined
): RoutePortal[] {
  const agreed = new Set(route.portalsAgreed ?? []);
  return portalsToAsk(route.steps, asking, towns, startName).filter(
    (portal) => !agreed.has(portalKey(portal))
  );
}

/**
 * The portals asked about that `route` reaches, read off what main laid on it
 * (`Route.portalsToAsk`): a *Walk here* is the way's first steps and carries
 * the whole way's list, so only those among its steps.
 */
export function portalsAskedOn(route: Route): RoutePortal[] {
  return (route.portalsToAsk ?? []).filter((portal) => portal.step < route.steps.length);
}

/** `route` carrying the player's agreement to `portals`, for the press. */
export function agreedTo(route: Route, portals: readonly RoutePortal[]): Route {
  return portals.length === 0 ? route : { ...route, portalsAgreed: portals.map(portalKey) };
}

/** `passes` with each of `portals` added once, in the order given. */
export function withPasses(
  passes: readonly PortalPass[],
  portals: readonly PortalPass[]
): PortalPass[] {
  return portalPasses([
    ...passes,
    ...portals.map(({ room, say, lands }) => ({ room, say, lands }))
  ]);
}
