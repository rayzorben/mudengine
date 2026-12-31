import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import MapView from './MapView';
import RouteMap from './RouteMap';
import { stepWords } from '../lib/stepWords';
import ClearField from './ClearField';
import PlanFights from './PlanFights';
import FareAsk from './FareAsk';
import PassageChip from './PassageChip';
import PortalAsk from './PortalAsk';
import Icon from './Icon';
import { agreedTo, portalsAskedOn, type PortalPass } from '@shared/portals';
import RouteLegs from './RouteLegs';
import RouteLines from './RouteLines';
import RouteForecast from './RouteForecast';
import RouteFetchStep from './RouteFetchStep';
import RouteRefusal from './RouteRefusal';
import RouteWays from './RouteWays';
import { type RouteStepsProps } from './RouteSteps';
import {
  FETCH_ALL,
  fetchedItems,
  fetchPicked,
  fetchStops,
  fetchSwitched,
  type FetchChoices,
  type FetchStop
} from '../lib/routeFetch';
import {
  ROUTE_VIEW_LABEL,
  keptWay,
  openingWay,
  plannedWays,
  sameOpening,
  wayName,
  wayRoute,
  type Way
} from '../lib/routeViews';
import { wayCards } from '../lib/routeWays';
import { ROUTE_VIEWS, type RouteView } from '@shared/config';
import { percent } from '../lib/outlook';
import { useHotkeys } from '../hooks/useHotkeys';
import { useListNavigation } from '../hooks/useListNavigation';
import { useRoomSearch } from '../hooks/useRoomSearch';
import { useLoopLap } from '../hooks/useLoopLap';
import { useRouteBoxes, type LoadRouteBoxes } from '../hooks/useRouteBoxes';
import RoomMatches from './RoomMatches';
import { healthShareWords } from '../lib/healthShare';
import { t } from '../lib/i18n';
import type { MapAway, MapLoader } from '@shared/map';
import { pathOf } from '@shared/walk';
import { errorMessage } from '@shared/values';
import { CLIENT_KEYS } from '@shared/keys';
import {
  asRoomReference,
  farePaid,
  fareOverShare,
  describeBlock,
  DIRECTION_NAME,
  lairsAlong,
  needsAlong,
  roomId,
  trapsAlong,
  type Direction,
  type RoomId,
  type Route,
  type RouteBlock,
  type WorldRoom
} from '@shared/world';
import { stoppedBefore } from '@shared/stopShort';
import { keepFocus } from '../lib/focus';
import type { RoomMarks } from '../lib/mapView';
import { tuning } from '../lib/tuning';
import type { Replanned, WalkStart } from '@shared/movement';
import type { LoopJoining } from '../lib/loops';
import type { PlannedHere } from '../hooks/useSlideOuts';
import type { FoundRoom } from '@shared/destinations';
import type { RoomNickname } from '@shared/roomNicknames';
import { nicknamedLabel, nicknameMarks } from '../lib/nicknames';

/** The ways main planned beside the plan, any of which may be on screen (`plannedWays`). */
function alternativesOf(route: Route): ReadonlyArray<Route> {
  return plannedWays(route).flatMap(({ way, route: one }) => (way === 'plan' ? [] : [one]));
}

/** The plan walked only as far as its step at `index`: *walk here* and *run here*. */
function prefixTo(plan: Route, index: number): Route {
  return { ...plan, steps: plan.steps.slice(0, index + 1) };
}

/**
 * Whether an alternative steps over none of the walls the plan crosses — the
 * test for *there is no other way*, which is said only when every route main
 * planned beside the plan walks through the same door.
 */
function avoidsWalls(other: Route, walls: readonly RouteBlock[]): boolean {
  return walls.every(
    (wall) =>
      wall.kind === 'unreachable' ||
      !other.steps.some((step) => step.from === wall.at && step.to === wall.to)
  );
}

export interface RoutePanelProps {
  open: boolean;
  onClose(): void;
  onSearch(query: string): Promise<FoundRoom[]>;
  /** The route as the panel opens on it: the way and the most direct way. */
  onRoute(room: WorldRoom): Promise<Route>;
  /** The same route with every other way beside it, asked once the first is drawn. */
  onWays(room: WorldRoom): Promise<Route>;
  /**
   * Walks the route that is on screen.
   *
   * Resolves to what happened: walking, why it could not, or **the plan drawn
   * again** — the character moved between the drawing and the press, and the
   * way from where it now stands comes back to be read and pressed again.
   * `run` is *Run it*: auto-combat turned off first, and left off (todo 06).
   * A *Stop before entering* press names its destination (`stopsBefore`).
   */
  onWalk(route: Route, run: boolean): Promise<WalkStart>;
  /** The two answers to a way through a vortex or the Negative Power Plane (issue 29). */
  vortex: {
    /** *Use this vortex and remember*: the character goes through these unasked. */
    pass(portals: PortalPass[]): void;
    /** *Disable routes through vortex*: *Do not use vortex or NPP* turned on; null, or why not. */
    avoid(): Promise<string | null>;
  };
  /**
   * Collects what the way needs first, then walks it (todo 07).
   *
   * Offered on whichever way is on screen, where it names items to go and
   * get — the doors it crosses, the spells its rooms cast (`itemsWanted`) —
   * every one of them, fetched in turn.
   */
  onCollectThenWalk(
    items: Array<{ id: number; name: string }>,
    route: Route,
    run: boolean
  ): Promise<string | null>;
  /**
   * A destination chosen elsewhere — clicking the map — to plan on opening.
   *
   * The plan still has to be read and walked deliberately. This skips the
   * *search*, not the review.
   */
  destination?: WorldRoom | null;
  /**
   * A name to open the panel already searching for, when the *room* could not
   * be settled — a room name clicked in the console that several rooms share.
   *
   * The realm has 3,779 distinct names over 55,806 rooms, so a click on `Town
   * Gates` names thirteen places and choosing one would be a guess with a walk
   * at the end of it. Seeding the search puts the ambiguity in front of the
   * reader as the list it is, which is the panel's own answer to this question
   * when the name is typed.
   */
  search?: string | null;
  /**
   * The realm around a room, for the picture of where the route ends.
   *
   * The same call the Map card makes, addressed at the same character —
   * `localMap` is a query about the realm, not about where anybody is
   * standing, so centring it on the destination is the whole change. The
   * window is the view's own, measured from its laid-out box, which is why
   * the fetch belongs to `MapView` and not to this panel.
   */
  onLoadMap: MapLoader;
  /** The way on screen cut into the boxes the map draws. */
  onLoadBoxes: LoadRouteBoxes;
  /** What every map draws on its rooms (`useRoomMarks`). */
  rooms: RoomMarks;
  /**
   * A room on the plan pointed at or clicked, and the pointer leaving it:
   * open the realm's answer about that room beside whatever named it — a row
   * of the list, or a room on the panel's own map.
   *
   * *Four lairs on the way, one is expected to kill you* is a summary, and
   * what the reader needs before walking it is what is actually in each — the
   * same panel the map opens, from the same query. `here` is *walk here* and
   * *run here* where the room is a step of the plan: the plan is on screen and stopping
   * short at a room is already what picking a step means. Null for a room on
   * the map the plan does not pass through, where the caller offers the map's
   * own action instead. `settled` is a click rather than a hover, the map's
   * rule: a click nails the panel down.
   *
   * Null where there is nothing to open, like `chooseOnMap` beside it.
   */
  onPeek: ((room: RoomId, at: Element, settled: boolean, here: PlannedHere | null) => void) | null;
  onPeekEnd: (() => void) | null;
  /**
   * A loop picked in the Loops modal, opened on the stop it joins. While its
   * leg is on screen the press starts the loop, and the lap walks the leg.
   */
  joining?: LoopJoining | null;
  /** The view a way opens in (`ui.routeView`); the panel's toggle changes it until it closes. */
  routeView: RouteView;
}

/**
 * Find a room, show the way there, and walk it.
 *
 * The steps are shown *before* anything can be walked, and that ordering is the
 * feature: a route is a plan to send commands to a live game, and a person gets
 * to read it first. Walking is a separate, deliberate action on a route already
 * on screen — never a side effect of choosing a destination.
 *
 * Execution itself belongs to the arbiter that owns the command queue
 * (docs/legacy-assessment.md §6); this only asks.
 *
 * A dialog that takes typed input, so it honours the focus policy: it takes the
 * caret while open and hands it back to the terminal on close.
 *
 * **Floating over the console, on the palette's own surface** — not the strip
 * docked under the terminal it used to be. Two reasons, and the second is the
 * one that matters: a docked strip appearing and disappearing takes rows from
 * the console, which resizes the terminal and goes out over NAWS; and this is
 * the palette's interaction throughout — a field that takes the caret on open,
 * a filtered list under it, `useListNavigation` through the rows, Escape and
 * click-away to leave. Two dialogs doing the same thing in two places is two
 * shapes to learn. `LoopsModal` made the same move for the same reason.
 */
export default function RoutePanel({
  open,
  onClose,
  onSearch,
  onRoute,
  onWays,
  onWalk,
  vortex,
  onCollectThenWalk,
  destination = null,
  search = null,
  onLoadMap,
  onLoadBoxes,
  rooms,
  onPeek,
  onPeekEnd,
  joining = null,
  routeView
}: RoutePanelProps) {
  const [query, setQuery] = useState('');
  const [route, setRoute] = useState<Route | null>(null);
  const [target, setTarget] = useState<WorldRoom | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  /**
   * The room a plan is being drawn to, until it lands or fails (todo 838). A
   * plan across Paradigm takes a median 184ms and up to 714ms, so the panel
   * says it is working; `--delay-planning` keeps a quick one from flashing.
   */
  const [planningTo, setPlanningTo] = useState<WorldRoom | null>(null);
  /** Whether the other ways of the plan on screen are still being planned (`onWays`). */
  const [planningWays, setPlanningWays] = useState(false);
  /** Why the other ways of the plan on screen could not be planned; null while they can or have been. */
  const [waysFailed, setWaysFailed] = useState<string | null>(null);
  /** The plan read first whose other ways are being planned, until they land or another plan is on screen. */
  const awaiting = useRef<Route | null>(null);
  /** The plan with its other ways, landed over the same plan as first read: the reader's picks stay. */
  const filled = useRef<Route | null>(null);
  /**
   * The plan main drew again, and which plan it was drawn to replace.
   *
   * Held with the route it describes rather than cleared by an effect, because
   * the answer *is* a `setRoute` and an effect keyed on the route would put the
   * sentence away in the same commit that put the plan on screen. Drawn only
   * while the plan on screen is still the one that came back; anything else
   * planned since makes it stale, which is exactly when it should go.
   */
  const [redrawn, setRedrawn] = useState<{ route: Route; was: Replanned } | null>(null);
  /**
   * Which step of the plan on screen the reader has picked out, if any.
   *
   * A route is planned to the room that was searched for, and the room somebody
   * actually wants is often on the way to it — the bank two rooms before the
   * guild, the corner where the corridor turns. The plan already lists every
   * one of them, so picking one costs nothing to compute: the prefix of a
   * route is a route.
   */
  const [picked, setPicked] = useState<number | null>(null);
  /**
   * Which of the plan's routes is on screen: the plan itself, the way round
   * the worst of it (`Route.otherWay`), the way with the right items
   * (`Route.carrying`), the way that spends a charge to skip the walk
   * (`Route.viaItem`), a way that is simply not the plan
   * (`Route.another`), the fewest moves (`Route.direct`), or the way
   * through a door once its key is fetched
   * (`Route.unlocks`). A choice among routes main already planned, never a
   * re-plan: the panel is a reader, and *Show it* swaps what is read.
   *
   * A plan refused for items the engine planned fetched is never on screen
   * itself: it opens on that way (`openingWay`), the fetch a step of it.
   * Null until the reader picks: the panel opens on the most direct way
   * where there is one (the user, 2026-12-10), and the plan is then a pick.
   */
  const [asked, setChosen] = useState<Way | null>(null);
  const chosen: Way = useMemo(
    () => (asked === null || route === null ? openingWay(route) : keptWay(route, asked)),
    [asked, route]
  );
  /** Whether the reader said to pay a way's fares over their share (`Route.fare`). */
  const [paying, setPaying] = useState(false);
  /**
   * Whether *Disable routes through vortex* was pressed for the room on screen
   * (issue 29): the strip saying vortexes are off stays until the panel plans
   * to another room or closes.
   */
  const [vortexOff, setVortexOff] = useState(false);
  /**
   * Which of the way's items are fetched before it is walked, and which item
   * where several would do (todo 07; a step of the way, the user,
   * 2026-12-02): every one until its switch is turned off.
   *
   * About **the way on screen**, whichever that is, so anything that changes
   * which way is on screen puts it back to all of them: both the plan and the
   * choice among its alternatives, in the two effects below.
   */
  const [fetching, setFetching] = useState<FetchChoices>(FETCH_ALL);
  /**
   * Whether to stop in the room before the destination rather than enter it.
   *
   * Walking to a boss is walking to the doorway: the reader wants to be at the
   * keyboard, or to have a party with them, before the last step is taken —
   * and the last step is the one that starts the fight. The plan already lists
   * the room before, so the whole of this is *do not send that last command*.
   *
   * **It belongs to the destination, not to the way**, which is the one thing
   * it does differently from the tick beside it. *Collect it first* names an
   * item on a particular route, so another route drops it; this says only
   * *do not enter the room at the end*, which is as true of the way round as
   * of the plan, and as true of a plan main redrew from where the character
   * has wandered to. So it survives both of those and goes when the reader
   * searches for somewhere else — a tick cleared by a redraw would have put
   * the character in the boss room on the very press that redrew the plan.
   *
   * Null until the reader presses it, and then it starts at MegaMUD's *Stop
   * before entering room* for the destination (`Route.arrival`, todo 144):
   * its 190 boss rooms start on.
   */
  const [stopShort, setStopShort] = useState<boolean | null>(null);
  /** MegaMUD's name for the destination, off each plan `onRoute` draws to it; a walk's redraw keeps it. */
  const [arrival, setArrival] = useState<RoomNickname | null>(null);
  const stopping = stopShort ?? arrival?.stopBefore === true;
  /** The ways to choose between, a card each under the head (`RouteWays`). */
  const ways = useMemo(() => (route === null ? [] : wayCards(route)), [route]);
  /** Folded runs of same-reading rooms that have been opened, by first step. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(() => new Set());
  const toggleRun = useCallback(
    (start: number) =>
      setUnfolded((current) => {
        const next = new Set(current);
        if (next.has(start)) next.delete(start);
        else next.add(start);
        return next;
      }),
    []
  );
  const shown: Route | null = route === null ? null : wayRoute(route, chosen);
  /**
   * How the way is drawn under the head: by area, as lines beside the other
   * ways, or as the health it costs. Opens at the setting each time the panel
   * opens; the toggle changes it until then.
   */
  const [view, setView] = useState<RouteView>(routeView);
  useEffect(() => {
    if (open) setView(routeView);
  }, [open, routeView]);
  const nextView = useCallback(
    () =>
      setView((current) => ROUTE_VIEWS[(ROUTE_VIEWS.indexOf(current) + 1) % ROUTE_VIEWS.length]!),
    []
  );
  /** The loop whose leg is on screen, if one is: its press starts the loop. */
  const forLoop = joining !== null && shown === joining.route ? joining : null;
  /** The portals of the way on screen the character asks about; none for a loop's leg, which the lap walks. */
  const portals = useMemo(
    () => (shown === null || forLoop !== null ? [] : portalsAskedOn(shown)),
    [shown, forLoop]
  );
  /**
   * What the way on screen fetches, each a step of it. None for a loop's
   * leg, which is the lap's to walk.
   */
  const fetches = useMemo(
    () => (shown === null || shown.blocked || forLoop !== null ? [] : fetchStops(shown)),
    [shown, forLoop]
  );
  const switchFetch = useCallback(
    (stop: FetchStop, on: boolean) => setFetching((current) => fetchSwitched(current, stop, on)),
    []
  );
  const pickFetch = useCallback(
    (stop: FetchStop, item: number) => setFetching((current) => fetchPicked(current, stop, item)),
    []
  );
  /**
   * How large a room is drawn in the picture of where the route ends.
   *
   * Opened at the dense end, which is the builder's rule: *as many rooms as
   * this box holds with every mark drawn*. The strip under the head is short
   * and wide, so that is a neighbourhood a few rooms deep and a long way
   * across, and the wheel and the hand reach the rest.
   */
  /**
   * Each fetch as a step of the way: a row between the legs either side of
   * it, and above a drawing, which has no rows. Held, so Legs splits the way
   * again only when a fetch or a choice changes.
   */
  const fetchRows = useMemo(
    () =>
      fetches.map((stop) => ({
        key: stop.item.id,
        after: stop.after,
        row: (
          <RouteFetchStep
            choices={fetching}
            onPick={pickFetch}
            onSwitch={switchFetch}
            stop={stop}
          />
        )
      })),
    [fetches, fetching, pickFetch, switchFetch]
  );
  const [zoom, setZoom] = useState(() => tuning().mapRoomPixelsDense);
  const inputRef = useRef<HTMLInputElement>(null);
  /**
   * Which plan the panel is waiting for, so a stale one can be disowned.
   *
   * A ref rather than state: nothing on screen changes when it moves, and it
   * has to be readable from inside a promise that closed over an older render.
   */
  const planning = useRef(0);

  /*
   * Whether what is typed names a room by its numbers rather than by its name.
   *
   * Read here as well as in main, off the same parser, for one reason: what to
   * say when nothing comes back. Main answers a reference from the index and
   * returns no room when the realm has none — and "No room by that name" is the
   * wrong sentence for `1/99999`, which is not a name and was never searched
   * for as one. Blaming the wrong thing is how somebody retypes a reference
   * that was never going to work.
   */
  const reference = asRoomReference(query);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => inputRef.current?.select());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  /**
   * Plans a route to `room`, landing the answer only while it is still the
   * latest plan: every plan, a close and a withdrawn destination bump
   * `planning`, so an older answer is disowned and never clears or sets
   * `planningTo` behind a newer one.
   */
  const plan = useCallback(
    (room: WorldRoom): void => {
      planning.current += 1;
      const mine = planning.current;
      setTarget(room);
      setRefused(null);
      setPlanningTo(room);
      // The loop's stop is planned already, as the lap's own leg.
      const joins =
        joining !== null && joining.at.map === room.map && joining.at.room === room.room;
      void (joins ? Promise.resolve(joining.route) : onRoute(room))
        .then((answer) => {
          if (planning.current !== mine) return;
          setRoute(answer);
          setArrival(answer.arrival ?? null);
          setPlanningTo(null);
          // The loop's own leg has no other ways. Any other plan's ways take
          // longer to make, and land over the way already on screen.
          if (joins) return;
          awaiting.current = answer;
          setPlanningWays(true);
          void onWays(room)
            .then((whole) => {
              // Disowned as a plan is, and by a plan drawn again from here since.
              if (planning.current !== mine || awaiting.current !== answer) return;
              awaiting.current = null;
              if (sameOpening(answer, whole)) filled.current = whole;
              setRoute(whole);
              setArrival(whole.arrival ?? null);
              setPlanningWays(false);
            })
            .catch((error) => {
              if (planning.current !== mine || awaiting.current !== answer) return;
              awaiting.current = null;
              // The way on screen stands and is no refusal: the rail says the others did not come.
              setWaysFailed(errorMessage(error));
              setPlanningWays(false);
            });
        })
        .catch((error) => {
          if (planning.current !== mine) return;
          setRefused(errorMessage(error));
          setPlanningTo(null);
        });
    },
    [joining, onRoute, onWays]
  );

  /*
   * A destination handed in from outside is planned straight away, so opening
   * the panel from a map click shows the steps rather than an empty search.
   *
   * **Guarded against a late answer, like the map fetch below.** A route
   * across the realm is an A* over 57,511 rooms and takes long enough to
   * outlive the panel: closing before it landed left the plan set on a closed
   * panel, and the *next* opening — from the palette, with no destination at
   * all — drew that stale route in place of its own search field. The clearing
   * effect had already run by then, so nothing further put it away.
   */
  useEffect(() => {
    if (!open || destination === null) return;
    plan(destination);
    return () => {
      planning.current += 1;
      setPlanningTo(null);
      setPlanningWays(false);
    };
  }, [open, destination, plan]);

  /*
   * A name handed in with no room settled: type it into the field for the
   * reader, so the matches list is what they see rather than an empty panel.
   * Keyed on the name itself, so clicking the same ambiguous name twice
   * re-seeds it after they have typed over it.
   */
  useEffect(() => {
    if (!open || search === null) return;
    setQuery(search);
  }, [open, search]);

  useEffect(() => {
    if (!open) {
      // And any plan still being computed is disowned, or it lands on the
      // panel after this has cleared it — see the destination effect above.
      planning.current += 1;
      // Empty the field, so the next opening starts with nothing typed (todo 136).
      setQuery('');
      setRoute(null);
      setTarget(null);
      setRefused(null);
      setPlanningTo(null);
      setPlanningWays(false);
    }
  }, [open]);

  /*
   * A pick belongs to the plan it was made on, so a new plan drops it.
   *
   * Keyed on the route *object*, which is replaced by every `setRoute` — the
   * four places that plan one, and the close that nulls it. Clearing it at
   * each of those instead would be wiring that has to be remembered at five
   * sites, which is the shape this codebase has twice found missing at half of
   * them; here the cost would be a `Walk here` button offering to walk to the
   * thirtieth step of a route that is no longer on screen.
   */
  useEffect(() => {
    const kept = filled.current === route && route !== null;
    filled.current = null;
    // Another plan on screen is one the ways being planned do not belong to.
    if (!kept && route !== awaiting.current) {
      awaiting.current = null;
      setPlanningWays(false);
    }
    // And why a plan's other ways did not come is said of that plan alone.
    if (route !== awaiting.current) setWaysFailed(null);
    // The same plan with its other ways landed: what was picked on it stays.
    if (kept) return;
    setPicked(null);
    setChosen(null);
    setPaying(false);
    setUnfolded(new Set());
    setFetching(FETCH_ALL);
  }, [route]);
  // A pick belongs to the list it was made on, and so does an opened run — and
  // a tick belongs to the door the way on screen goes through, which another
  // way need not.
  useEffect(() => {
    setPicked(null);
    setUnfolded(new Set());
    setFetching(FETCH_ALL);
  }, [chosen]);
  /*
   * And the tick that says *do not enter the room at the end* belongs to that
   * room, so it goes when the reader chooses another one — and with it when
   * the panel closes, which nulls the target. Keyed on the destination rather
   * than on the route, because every replan to the same room is still a walk
   * into the same boss.
   */
  useEffect(() => {
    setStopShort(null);
    setArrival(null);
    setVortexOff(false);
  }, [target]);

  /*
   * The destination's own neighbourhood: which room the window is centred on.
   *
   * The fetch itself — its radius, its late answers, the empty map a realm
   * with nothing for the room comes back with — is `MapView`'s, as it is for
   * every other map. This panel says only *look here*.
   */
  const centre = useMemo(
    () => (target === null ? null : roomId(target.map, target.room)),
    [target]
  );
  /*
   * The way the map draws, whole (`RouteMap`). With *Stop before entering* on
   * it ends where `walk()` trims it, a room short or in a random landing. A loop's
   * leg is drawn with the lap after it, since the lap is what the press starts
   * (Ray, 2026-12-24: one step of a 24-step lap was all it showed).
   */
  const lap = useLoopLap(open ? forLoop : null);
  const walked = useMemo((): Route | null => {
    // A refusal has no steps; the way a gate keeps the character off is drawn, though never walked.
    if (shown === null || shown.steps.length === 0 || lap === undefined) return null;
    if (lap !== null) return { ...shown, steps: [...shown.steps, ...lap.steps] };
    return stopping ? stoppedBefore(shown) : shown;
  }, [shown, stopping, lap]);
  const lapShown = useMemo(
    () =>
      lap === null || lap === undefined ? null : { of: lap, walkIn: shown?.steps.length ?? 0 },
    [lap, shown]
  );
  const { key: wayKey, boxes } = useRouteBoxes(onLoadBoxes, open ? walked : null);
  /* The room looked at up or down some stairs, until the way changes or the reader goes back. */
  const [looked, setLooked] = useState<{ way: string; at: RoomId } | null>(null);
  const lookedAt = looked !== null && looked.way === wayKey ? looked.at : null;
  const look = useCallback(
    (away: MapAway): void => setLooked({ way: wayKey, at: away.to }),
    [wayKey]
  );
  const trail = useMemo(() => (walked === null ? null : pathOf(walked.steps)), [walked]);
  /* The map over the whole panel, while the way is drawn, until it is put back or the panel closes. */
  const [enlarged, setEnlarged] = useState(false);
  const fullMap = enlarged && walked !== null && boxes != null;
  useEffect(() => {
    if (!open) setEnlarged(false);
  }, [open]);
  // A look is this way's and this opening's: neither another way nor a reopening brings it back.
  useEffect(() => setLooked(null), [open, wayKey]);
  /* One element for as long as the reason holds, so the view's memo holds too. */
  const empty = useMemo(() => <div className="empty">{t('cards.map.emptyNoWorldData')}</div>, []);

  /*
   * Debounced: the realm has 55,806 rooms and a two-letter query matches a lot
   * of them. The same search as the palette's, so the two answer typing at
   * one speed. A search that died says why, and leaves no stale matches.
   * Before anything is typed it lists the latest rooms walked to.
   */
  const { matches, failed } = useRoomSearch(onSearch, query, true);
  useEffect(() => {
    if (failed !== null) setRefused(failed);
  }, [failed]);

  /*
   * A room chosen from the list, planned. Stamped with the request it belongs
   * to for the destination effect's reason: closing the panel — or choosing a
   * second room — while an A* over 57,511 rooms is still running would
   * otherwise land the abandoned plan on top of whatever replaced it.
   */
  const choose = (room: WorldRoom): void => {
    plan(room);
  };

  /*
   * The same navigation the command palette uses, from the same hook.
   *
   * It used to be different here: Enter took `matches[0]` whatever was under
   * the pointer, and the arrows did nothing at all. Two filtered lists, two
   * states of completeness, because each surface hand-rolled its own keys.
   * Sharing the behaviour is what stops that recurring.
   */
  const list = useListNavigation<FoundRoom>({
    // Only while the list is what is on screen: once a route is planned the
    // panel is showing steps, and the arrows have nothing to point at.
    items: route ? [] : matches,
    onChoose: choose,
    // Escape puts a map drawn over the whole panel back first.
    onCancel: fullMap ? () => setEnlarged(false) : onClose
  });

  const walk = useCallback(
    (plan: Route, run = false, agreed = false): void => {
      // The lap walks its own leg, so the whole way starts the loop; a step
      // pressed short of the stop is still a walk.
      if (forLoop !== null && plan === shown) {
        forLoop.start(run);
        onClose();
        return;
      }
      if (route?.fare !== undefined && fareOverShare(route.fare) && !paying) {
        setRefused(t('cards.route.fare.payFirst'));
        return;
      }
      // *Use this vortex and remember* is the agreement to the vortexes the press reaches; main walks none unagreed.
      const pressedPortals = forLoop !== null ? [] : portalsAskedOn(plan);
      if (pressedPortals.length > 0 && !agreed) {
        setRefused(t('cards.route.portal.answerFirst'));
        return;
      }
      /*
       * A way with a fetch step on is a different press: main goes and gets
       * every item the steps name, one after another, and walks it once the
       * pack holds them all. The errand refuses out loud if it cannot reach one.
       *
       * **Only about the whole way on screen**, which is what the steps were
       * drawn from. A prefix is built by slicing the steps (`peek`, and a
       * picked row), and a shallow copy carries the whole route's `walls` and
       * `hazards` onto a walk that stops three rooms along — so *Walk here*
       * would leave to go shopping for a key for a door it never reaches.
       */
      /*
       * A way planned as though the pack held something (`Route.needs`) is
       * collected whatever its switch says — walked without it, it stops at
       * the door — and a prefix of it collects only what *its* steps reach
       * (`needsAlong`), so one that stops short of the door fetches nothing.
       */
      const needed = plan === shown ? fetchedItems(fetches, fetching) : needsAlong(plan);
      /*
       * *Stop before entering* drops the last step, unless it lands at random
       * (`stopShort`: main cuts the way from the landing), by the same rule: about
       * the whole way on screen, never a prefix, because *Walk here* has
       * already named the room it stops at and stopping one short of that is
       * not what was asked for.
       *
       * The item is still read off the **untruncated** plan, deliberately.
       * The key for the boss's door is wanted exactly as much by somebody
       * waiting in the doorway for a party as by somebody walking straight
       * in — the whole point of stopping there is to go in afterwards — so
       * the two ticks compose rather than cancelling each other.
       *
       * A one-step plan is already standing in the room before, so there is
       * nothing to walk and the press says so rather than sending an empty
       * route. Only reachable this way: every other caller passes a prefix,
       * which is not `shown`.
       */
      const trimmed = stopping && plan === shown ? stoppedBefore(plan) : null;
      if (trimmed !== null && trimmed.steps.length === 0) {
        setRefused(t('cards.route.alreadyBefore', { roomName: plan.steps[0]!.name }));
        return;
      }
      /*
       * The room it stops before goes with the press (`stopsBefore`), so a
       * plan main redraws from where the character has wandered to is drawn
       * to the destination and comes back whole: the toggle, still on, trims
       * it once on the next press. Drawn to the room before, it stopped two
       * short (todo 157).
       */
      // And the fare's answer with it: main walks no way over the share unanswered.
      const way = trimmed ?? plan;
      const walked: Route = agreedTo(paying ? farePaid(way) : way, pressedPortals);
      /*
       * The errand answers in the older shape: it walks to a shop and plans the
       * way on from there itself, so a plan handed to it cannot be stale and
       * there is nothing for it to redraw.
       */
      // *Use this vortex and remember* keeps its vortexes once the press is past every refusal here.
      if (agreed && pressedPortals.length > 0) vortex.pass(pressedPortals);
      // *Run it* rides through both doors: the errand carries it to the walk
      // it ends in, so the ticks and the press compose as they do for a walk.
      const started: Promise<WalkStart> =
        needed.length === 0
          ? onWalk(walked, run)
          : onCollectThenWalk(needed, walked, run).then((reason) =>
              reason === null ? { started: true } : { refused: reason }
            );
      void started
        .then((answer) => {
          if ('replanned' in answer) {
            // The new plan replaces what is on screen, and the sentence above it
            // says what changed. The press that walks it is the next one, which
            // is measured afresh — agreeing to a journey is agreeing to that one.
            setRefused(null);
            setRoute(answer.replanned.route);
            setRedrawn({ route: answer.replanned.route, was: answer.replanned });
            return;
          }
          setRedrawn(null);
          setRefused('refused' in answer ? answer.refused : null);
          // Closing on success puts the caret back in the terminal, which is where
          // it belongs while something is walking you around: the walk stops the
          // moment you type, and you need to be able to.
          if ('started' in answer) onClose();
        })
        .catch((error) => setRefused(errorMessage(error)));
    },
    [
      fetches,
      fetching,
      paying,
      forLoop,
      stopping,
      onCollectThenWalk,
      onWalk,
      vortex,
      onClose,
      route,
      shown
    ]
  );

  /**
   * Open the realm's answer about a room on the plan, beside whatever named
   * it: a row of the list, or a room on the map under the head.
   *
   * The walk it offers is *this far and no further* — the prefix of a route is
   * a route, which is the same fact the picked row's own button rests on. A
   * room the plan does not pass through — the map draws the destination's
   * neighbours too — offers no prefix; the caller offers the map's own action
   * for it, rather than a button that walks somewhere arbitrary.
   *
   * `useCallback` because `MapView` is memoised and takes this as a prop: an
   * arrow built per render would redraw the picture on every keystroke in
   * the field above it.
   */
  const peek = useCallback(
    (room: RoomId, at: Element, settled: boolean): void => {
      if (onPeek === null || shown === null) return;
      const index = shown.steps.findIndex((step) => step.to === room);
      if (index < 0 || shown.blocked) {
        // A way nothing walks (`Route.closed`) is peeked at without a walk.
        onPeek(room, at, settled, null);
        return;
      }
      const prefix = prefixTo(shown, index);
      onPeek(room, at, settled, {
        walk: () => walk(prefix),
        run: () => walk(prefix, true)
      });
    },
    [onPeek, shown, walk]
  );

  /** Whether a fare over the share is still waiting on the reader's answer. */
  const fare = route?.fare;
  const choosing = fare !== undefined && fareOverShare(fare) && !paying;
  /** True when there is a plan on screen that could actually be walked. */
  const steppable = shown !== null && !shown.blocked && shown.steps.length > 0 && !choosing;
  /**
   * And walkable whole by Walk, Run and Enter: no vortex on it to answer, since
   * *Use this vortex and remember* is its walk. A *Walk here* short of the
   * vortex is `steppable` alone.
   */
  const walkable = steppable && portals.length === 0;

  /** *Use this vortex and remember*: the way on screen walked agreed, its vortexes kept (`walk`). */
  const takeVortex = useCallback(() => {
    if (shown !== null) walk(shown, false, true);
  }, [shown, walk]);

  /** *Disable routes through vortex*: the setting on, then the same room planned again without one. */
  const avoidVortex = useCallback(() => {
    void vortex
      .avoid()
      .then((reason) => {
        if (reason !== null) {
          setRefused(reason);
          return;
        }
        setVortexOff(true);
        if (target !== null) plan(target);
      })
      .catch((error) => setRefused(errorMessage(error)));
  }, [vortex, target, plan]);

  /*
   * The two presses from the keyboard: Alt R runs it, Alt G walks it. At the
   * window rather than on the form, because a click on the panel's own
   * background leaves the caret on the body, and only while a plan is on
   * screen, so neither chord is taken from the game the rest of the time.
   */
  useHotkeys(
    open && walkable && shown !== null
      ? [
          { ...CLIENT_KEYS.runRoute, run: () => walk(shown, true) },
          { ...CLIENT_KEYS.walkRoute, run: () => walk(shown) },
          { ...CLIENT_KEYS.routeView, run: nextView }
        ]
      : []
  );

  if (!open) return null;

  return (
    // The palette's scrim, whole: one dismissal rule for every dialog that
    // floats over the console, rather than a second one that drifts from it.
    <div className="palette-scrim" onMouseDown={onClose} role="presentation">
      <form
        aria-label={t('cards.route.dialogLabel')}
        aria-modal="true"
        className="surface route-panel"
        data-full-map={fullMap ? 'true' : undefined}
        data-plan={route !== null && shown !== null}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          /*
           * Enter means "the obvious next thing", and what that is depends on
           * what is on screen: a list of rooms, and it is the highlighted one; a
           * plan, and it is walking it. Ctrl-K, route, Enter, a name, Enter,
           * Enter — and the character is moving, without the hand leaving the
           * keyboard.
           *
           * This does not skip the review the panel exists for. The plan is
           * already drawn when the second Enter is pressed; walking is still a
           * separate, deliberate keystroke on a route the player can see, which
           * is the rule — never a side effect of choosing a destination.
           */
          if (walkable && shown !== null) {
            walk(shown);
            return;
          }
          // Whatever is highlighted, not whatever happens to be first.
          if (list.active) choose(list.active);
        }}
      >
        <div className="route-search">
          <ClearField
            label={t('cards.route.searchAria')}
            onClear={() => setQuery('')}
            query={query}
          >
            <input
              aria-label={t('cards.route.searchAria')}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                /*
                 * Enter means "the obvious next thing", and what that is depends on
                 * what is on screen: a list of rooms, and it is the highlighted
                 * one; a plan, and it is walking it. Ctrl-K, route, Enter, a name,
                 * Enter, Enter — and the character is moving without a hand leaving
                 * the keyboard.
                 *
                 * Handled here rather than left to the form's implicit submission,
                 * which is a browser default that is easy to lose: the list hook
                 * already claims Enter when it has something to choose, so the two
                 * meanings belong in one place where the order between them is
                 * visible.
                 *
                 * It does not skip the review this panel exists for. The plan is
                 * already drawn when this fires — walking stays a separate,
                 * deliberate keystroke on a route the player can see, never a side
                 * effect of choosing a destination.
                 */
                if (event.key === 'Enter' && walkable && shown !== null) {
                  event.preventDefault();
                  walk(shown);
                  return;
                }
                list.onKeyDown(event);
              }}
              /* Says the second thing the field accepts, because nothing else
               does: the Room card's badge shows `1/2150` and somebody who
               typed it here used to get a name search that found nothing.
               A feature nobody can find is one that was never built. */
              placeholder={t('cards.route.searchPlaceholder')}
              ref={inputRef}
              value={query}
            />
          </ClearField>
          <button
            aria-label={t('cards.route.closeAria')}
            className="quiet"
            onClick={onClose}
            type="button"
          >
            ✕
          </button>
        </div>

        {/*
        Everything under the field scrolls as one, the way the palette's own
        list does: the panel is a fixed box over the console, so the plan and
        the matches share the room left under the field rather than each
        growing the dialog.
      */}
        <div className="route-body">
          {/* Refusals and failures share this one line, under the search box
            rather than inside any single branch: a route or search that failed
            outright has no result area of its own to say so in. */}
          {refused && <div className="route-refused">{refused}</div>}

          {planningTo !== null && (
            <div className="route-planning" role="status">
              <span aria-hidden="true" className="dot planning" />
              {t('cards.route.planning', { roomName: planningTo.name })}
            </div>
          )}

          {/* The plan was drawn again from here, and this is what changed about
            it. Drawn only while the plan on screen is still that one: anything
            planned since makes the sentence a claim about a route nobody is
            looking at. It comes back only for what the new way needs. */}
          {redrawn !== null && redrawn.route === route && (
            <div className="route-redrawn">
              <div>{t('cards.route.redrawn')}</div>
              <div className="route-redrawn-why">
                {t('cards.route.redrawnNeeds', { needList: redrawn.was.demands.join(', ') })}
              </div>
            </div>
          )}

          {route !== null && shown !== null ? (
            <div className="route-result">
              {/* Which way is on screen and what else main planned, a card
              each down the left (the user, 2026-12-11, from mockup B). The
              way through what is kept out of and the way round it are two
              of them, so nothing is asked before a walk. */}
              <RouteWays
                cards={ways}
                chosen={chosen}
                onChoose={setChosen}
                failed={waysFailed}
                planning={planningWays}
              />
              <div className="route-main">
                <div className="route-head">
                  <strong>
                    {target === null
                      ? null
                      : nicknamedLabel({ name: target.name, nickname: arrival })}
                  </strong>
                  <span className="chip off">
                    {target?.map}/{target?.room}
                  </span>
                  {nicknameMarks(arrival).map((mark) => (
                    <span className="chip off" key={mark}>
                      {mark}
                    </span>
                  ))}
                  {/*
              What the realm data says about the room being planned to, so a
              room clicked on the map or picked from the search says what it
              is before anybody walks there -- a shop, a lair, and which ways
              lead out of it. A room elsewhere has no card; this is the place
              its facts were missing from.
            */}
                  {target?.shop !== undefined && (
                    <span className="chip quiet">{t('cards.route.destination.shopChip')}</span>
                  )}
                  {target?.lair !== undefined && (
                    <span className="chip warn">{t('cards.route.destination.lairChip')}</span>
                  )}
                  {target !== null && target.exits.length > 0 && (
                    <span className="quiet">
                      {t('cards.route.destination.exits', {
                        exitList: target.exits
                          .map(
                            (exit) => DIRECTION_NAME[exit.direction as Direction] ?? exit.direction
                          )
                          .join(', ')
                      })}
                    </span>
                  )}
                  {/* How the way below is drawn; the setting picks the first (`ui.routeView`). */}
                  {shown !== null && shown.steps.length > 0 && (
                    <span
                      aria-label={t('cards.route.view.toggleAria')}
                      className="route-view-toggle"
                      role="group"
                      title={t('cards.route.view.toggleTooltip')}
                    >
                      {ROUTE_VIEWS.map((key) => (
                        <button
                          aria-pressed={view === key}
                          data-view={key}
                          key={key}
                          onClick={() => setView(key)}
                          onMouseDown={keepFocus}
                          type="button"
                        >
                          {ROUTE_VIEW_LABEL[key]}
                        </button>
                      ))}
                    </span>
                  )}
                </div>

                {/*
                 * The whole way, start to end, in pages (`RouteMap`); with no
                 * way to draw, the map around the destination, where the door
                 * that stopped a refused route is often on screen.
                 *
                 * Never a chooser: a click that re-planned to the room next
                 * door would swap the steps under a `Walk it` somebody is
                 * reaching for, so it opens the quick view, as on the Map card.
                 */}
                {centre !== null && (
                  <div className="route-map">
                    {/* Kept while a room is looked at, so going back is to the page left. */}
                    {boxes != null && walked !== null && (
                      <div className="route-map-way" hidden={lookedAt !== null}>
                        <RouteMap
                          full={fullMap}
                          boxes={boxes}
                          key={wayKey}
                          lap={lapShown}
                          onFull={setEnlarged}
                          onLook={look}
                          onPeek={onPeek === null ? undefined : peek}
                          onPeekEnd={onPeekEnd ?? undefined}
                          rooms={rooms}
                          steps={walked.steps}
                        />
                      </div>
                    )}
                    {((boxes === null && lap !== undefined) || lookedAt !== null) && (
                      <MapView
                        centre={lookedAt ?? centre}
                        empty={empty}
                        focus={lookedAt === null ? 'destination' : 'centre'}
                        load={onLoadMap}
                        name="route"
                        onPeek={onPeek === null ? undefined : peek}
                        onPeekEnd={onPeekEnd ?? undefined}
                        onZoom={setZoom}
                        rooms={rooms}
                        walker={null}
                        {...(trail === null ? {} : { path: trail })}
                        zoom={zoom}
                      />
                    )}
                    {lookedAt !== null && (
                      <button
                        className="chip pick map-back"
                        onClick={() => setLooked(null)}
                        onMouseDown={keepFocus}
                        type="button"
                      >
                        {t('cards.route.map.back')}
                      </button>
                    )}
                  </div>
                )}

                {route.blocked && shown === route ? (
                  // A refusal with a way its items open is not drawn here: it
                  // opens on that way (`openingWay`), the fetch a step of it.
                  <RouteRefusal route={route} />
                ) : shown.steps.length === 0 ? (
                  <div className="empty">{t('cards.route.alreadyHere')}</div>
                ) : (
                  // One scroller under the map; the summary and its presses are
                  // drawn last in it and stay at its foot (`.route-detail`).
                  <div className="route-detail">
                    {/* Why the way on screen fetches first: what refused the
                  plan without it, in the plan's own words. */}
                    {route.blocked && (
                      <div className="route-needs">
                        <span>{t('cards.route.fetch.refusedWithout')}</span>
                        <RouteRefusal route={route} />
                      </div>
                    )}
                    <PlanFights
                      fights={
                        (chosen === 'direct' || shown.needs !== undefined ? shown : route).fights
                      }
                    />
                    {route.fare !== undefined && (
                      <FareAsk fare={route.fare} onPay={() => setPaying(true)} paying={paying} />
                    )}
                    {portals.length > 0 && (
                      <PortalAsk
                        onAvoid={avoidVortex}
                        onTake={takeVortex}
                        portals={portals}
                        // The way around is around the plan's portals, so only the plan names it.
                        roundSteps={
                          chosen !== 'plan' ? null : (route.roundPortal?.steps.length ?? null)
                        }
                        stepCount={shown.steps.length}
                      />
                    )}
                    {vortexOff && (
                      <p className="route-vortex-off" role="status">
                        <Icon name="portal" />
                        {t('cards.route.portal.off')}
                      </p>
                    )}
                    <div className="route-summary">
                      {/* How far, and nothing else. The router's cost is the
                    number it sorted the ways by, not a number anybody walks
                    on, and beside it *57 steps* read as one of a pair. */}
                      <span>{stepWords(shown.steps.length)}</span>
                      {/* Which route this is, when it is not the plan, or the
                    plan is not what the panel opened on. The cards say it
                    where they are drawn. */}
                      {ways.length === 0 && (chosen !== 'plan' || openingWay(route) !== 'plan') && (
                        <span className={chosen === 'direct' ? 'chip direct' : 'chip off'}>
                          {wayName(chosen)}
                        </span>
                      )}
                      {/* The traps, counted at the head of the list where the
                    reader is. Each trapped step wears its own chip below, and
                    on a forty-step route that chip sits under the fold while
                    the `Walk it` button does not — a route that hurts should
                    say so beside the button that walks it. The worst damage is
                    the number that decides; nothing is said about damage when
                    no trap states one, because *up to 0* is a figure the data
                    never gave. */}
                      {(() => {
                        const traps = trapsAlong(shown.steps);
                        if (traps.count === 0) return null;
                        const count =
                          traps.count === 1
                            ? t('cards.route.traps.one')
                            : t('cards.route.traps.many', { trapCount: traps.count });
                        return (
                          <span className="chip bad" data-traps={traps.count}>
                            {traps.worst === null
                              ? count
                              : `${count} · ${t('cards.route.trapDamage', { damage: traps.worst })}`}
                          </span>
                        );
                      })()}
                      {/* And the draw, where the way ends in one. Beside the
                    button rather than only on its step, because it changes
                    what pressing the button means: the plan stops at the
                    scatter, the client carries on from wherever the realm
                    puts the character, and the figure is how much walking
                    that is expected to take. */}
                      {(() => {
                        const drawn = shown.steps.at(-1)?.scatter;
                        if (drawn === undefined) return null;
                        return (
                          <span className="chip warn">
                            {t('cards.route.scatter', {
                              spellName: drawn.landing.name,
                              roomCount: drawn.rooms,
                              moves: Math.round(drawn.moves)
                            })}
                          </span>
                        );
                      })()}
                      {/* And the lairs, by the same rule: what the router priced
                    the walk by, said where the button is. The worst share of
                    the health bar is the number that decides; a deadly one
                    says so, because the router walks it only when there is no
                    other way, and that is the one fact the reader needs. */}
                      {(() => {
                        const lairs = lairsAlong(shown.steps);
                        if (lairs.count === 0 && lairs.deadly === null) return null;
                        // A room deadly by its own spell is named with no lair
                        // counted: the count is the lairs', the death is either's.
                        const count =
                          lairs.count === 0
                            ? null
                            : lairs.count === 1
                              ? t('cards.route.lairs.one')
                              : t('cards.route.lairs.many', { lairCount: lairs.count });
                        const worst =
                          lairs.worst === null
                            ? null
                            : t('cards.route.lairWorst', {
                                percent: Math.round(lairs.worst * 100)
                              });
                        /*
                         * **Which room**, not merely that there is one. On a
                         * hundred-and-four-step route *one is expected to kill
                         * you* left the reader to scroll for a chip; the room is
                         * named here and is the control that opens its quick
                         * view, so what is in it is one point away.
                         *
                         * And *there is no other way* is said only where the
                         * router looked and found none — none of the routes it
                         * planned beside this one avoids the room. It used to be
                         * asserted off the price of a single search, which is
                         * an absolute drawn from a relative result.
                         */
                        const deadly = lairs.deadly;
                        const avoided =
                          deadly !== null &&
                          alternativesOf(route).some(
                            (other) =>
                              other !== undefined &&
                              other !== shown &&
                              !other.steps.some((step) => step.to === deadly.room)
                          );
                        return (
                          <span
                            className={deadly !== null ? 'chip bad' : 'chip warn'}
                            data-lairs={lairs.count}
                          >
                            {count}
                            {deadly === null ? (
                              worst === null ? null : (
                                ` · ${worst}`
                              )
                            ) : (
                              <>
                                {count === null ? null : ' · '}
                                {t('cards.route.lairDeadlyAt')}{' '}
                                <button
                                  className="lookup"
                                  onClick={(event) => peek(deadly.room, event.currentTarget, true)}
                                  onMouseDown={keepFocus}
                                  type="button"
                                >
                                  {deadly.name}
                                </button>
                                {avoided ? '' : `, ${t('cards.route.lairDeadly')}`}
                              </>
                            )}
                          </span>
                        );
                      })()}
                      {/* What the rooms on the way do to whoever walks through
                    them, and — the half that decides what to do — what would
                    stop it. A hundred rooms of the Silver River are a corridor
                    if you fetch a log raft first and a wall of damage if you
                    do not, and the client has known which items those are all
                    along and never said. */}
                      {(shown.hazards ?? []).map((hazard) =>
                        hazard.corridor !== undefined ? (
                          <PassageChip
                            key={`corridor:${hazard.spell}`}
                            hazard={hazard}
                            corridor={hazard.corridor}
                          />
                        ) : (
                          <span
                            className={hazard.unread || hazard.summons ? 'chip warn' : 'chip bad'}
                            key={hazard.spell}
                            title={
                              hazard.needsSpell.length > 0
                                ? t('cards.route.hazardSpell', {
                                    spellList: hazard.needsSpell.join(', ')
                                  })
                                : undefined
                            }
                          >
                            {[
                              hazard.rooms === 1
                                ? t('cards.route.hazardRooms.one', { spellName: hazard.spell })
                                : t('cards.route.hazardRooms.many', {
                                    spellName: hazard.spell,
                                    roomCount: hazard.rooms
                                  }),
                              hazard.unread
                                ? t('cards.route.hazardUnread')
                                : hazard.summons && hazard.share === null
                                  ? t('cards.route.hazardSummons')
                                  : hazard.share === null
                                    ? null
                                    : healthShareWords(hazard.share)
                            ]
                              .filter((part) => part !== null)
                              .join(' · ')}
                          </span>
                        )
                      )}
                      {/* A loop's leg is the lap's to walk: neither the tick
                    below, nor *Run it*, reaches it. */}
                      {/* And the toggle that says *walk up to it, not into it*.
                    Beside the press it changes: walking to a boss is walking to the doorway, and
                    the reader wants to be at the keyboard — or to have a
                    party standing with them — before the step that starts
                    the fight goes out.

                    It names **neither** room. *Entering* can only mean the
                    destination, which the head states one line above in the
                    place the reader already looks for it, so repeating it
                    here spent the row's width restating the head; the room it
                    actually stops in was never the label's and stays the
                    tooltip. Offered on any walkable plan, one step included —
                    there the answer is *you are already in the room before*,
                    which is a fact worth having and not nothing. */}
                      {(() => {
                        const into = shown.steps.at(-1);
                        if (into === undefined || forLoop !== null) return null;
                        const cut = stoppedBefore(shown);
                        // Past a random landing the way is planned from where it lands: no name yet.
                        const stopsAt =
                          cut.steps.length === shown.steps.length
                            ? t('cards.route.stopShortUnplanned', { roomName: into.name })
                            : cut.steps.length === 0
                              ? null
                              : t('cards.route.stopShortTooltip', {
                                  roomName: cut.steps.at(-1)!.name
                                });
                        return (
                          <button
                            aria-pressed={stopping}
                            className="chip pick route-stop"
                            onClick={() => setStopShort(!stopping)}
                            onMouseDown={keepFocus}
                            title={
                              [
                                stopsAt,
                                arrival?.stopBefore === true
                                  ? t('cards.route.stopShortMegamud', { nickname: arrival.name })
                                  : null
                              ]
                                .filter((line) => line !== null)
                                .join('\n') || undefined
                            }
                            type="button"
                          >
                            {t('cards.route.stopShort')}
                          </button>
                        );
                      })()}
                      {/* The two presses, in one box so the head can wrap
                    without wrapping *between them*. They are one choice —
                    walk this way, or run it — and a head wearing three chips
                    put *Run it* at the end of one line and *Walk it* at the
                    start of the next, which reads as two unrelated controls
                    and costs a row nothing is in. */}
                      <div className="route-presses">
                        {/* *Run it* (todo 06): the same press with auto-combat
                      turned off first and left off — turn off, go.
                      `type="button"` because Enter is *Walk it*, and not
                      `.primary` because the panel spends its one filled
                      control on that. For a loop it starts the lap, which
                      fights from the loop's first room. */}
                        <button
                          className="route-run"
                          disabled={!walkable}
                          onClick={() => walk(shown, true)}
                          title={
                            forLoop === null
                              ? t('cards.route.runTooltip')
                              : t('cards.route.runToLoopTooltip', { loopName: forLoop.loopName })
                          }
                          type="button"
                        >
                          {forLoop !== null
                            ? t('cards.route.runToLoopButton')
                            : shown.chances === undefined
                              ? t('cards.route.runButton')
                              : shown.chances.run === null
                                ? t('cards.route.runButtonUnread')
                                : t('cards.route.runButtonChance', {
                                    percent: percent(shown.chances.run)
                                  })}
                        </button>
                        {/* The one filled control in this panel, per §3.3: walking
                      is the action, everything else here is reading. */}
                        {/* Also the form's default action, so Enter walks it. */}
                        <button
                          className="primary"
                          data-joins={forLoop?.loopName}
                          disabled={!walkable}
                          title={
                            forLoop === null
                              ? t('cards.route.walkTooltip')
                              : t('cards.route.walkToLoopTooltip', {
                                  loopName: forLoop.loopName,
                                  roomName: forLoop.at.name
                                })
                          }
                          type="submit"
                        >
                          {forLoop !== null
                            ? t('cards.route.walkToLoopButton')
                            : shown.chances === undefined
                              ? t('cards.route.walkButton')
                              : shown.chances.walk === null
                                ? t('cards.route.walkButtonUnread')
                                : t('cards.route.walkButtonChance', {
                                    percent: percent(shown.chances.walk)
                                  })}
                        </button>
                      </div>
                    </div>
                    {/* What this way itself crosses that the character cannot
                  pass: a door below both skills, walked because nothing else
                  leads there. Said at the head, because the walker will stop
                  at that door and somebody about to walk eighty steps to it
                  should know first; and *there is no other way* only where
                  the router looked and none of the routes it planned beside
                  this one avoids the door. */}
                    {(shown.walls ?? []).length > 0 && (
                      <div className="route-needs">
                        <span>{t('cards.route.crossesWalls')}</span>
                        <ul className="route-blocked">
                          {shown.walls!.map((block, index) => (
                            <li key={`${block.kind}-${index}`}>{describeBlock(block)}</li>
                          ))}
                        </ul>
                        {shown === route &&
                          !alternativesOf(route).some(
                            (other) => other !== undefined && avoidsWalls(other, route.walls!)
                          ) && <span>{t('cards.route.noOtherWay')}</span>}
                      </div>
                    )}
                    {/* A walkable route that crosses a wall carries what the
                  cheaper way needed. Said before the steps, one condition per
                  line as the refusal says them, because the reader deciding
                  between four hundred steps through doors that will not open
                  and fetching a talisman needs the second half of that choice. */}
                    {(shown.blocks ?? []).length > 0 && (
                      <div className="route-needs">
                        <span>
                          {chosen === 'closed'
                            ? t('cards.route.closedNeeds')
                            : t('cards.route.shorterNeeds')}
                        </span>
                        <ul className="route-blocked">
                          {shown.blocks!.map((block, index) => (
                            <li key={`${block.kind}-${index}`}>{describeBlock(block)}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {/* What to carry so the rooms on the way stop hurting. At
                  the top, where the decision is made: a route that says *carry
                  a log raft* before its first step is a route somebody walks
                  once, and the same route without the sentence is one they
                  walk and then rest for ten minutes. Only what the pack does
                  not already hold — the router has already stopped pricing
                  what it does. Said by the fetch steps where the way has
                  them, so here only for a loop's leg, which draws none. */}
                    {(() => {
                      const needs = new Map<number, string>();
                      for (const hazard of shown.hazards ?? []) {
                        for (const item of hazard.needs) needs.set(item.id, item.name);
                      }
                      if (needs.size === 0 || fetches.length > 0) return null;
                      return (
                        <div className="route-needs">
                          <span>{t('cards.route.hazardCarry')}</span>
                          <ul className="route-blocked">
                            {[...needs].map(([id, name]) => (
                              <li key={id}>{name}</li>
                            ))}
                          </ul>
                        </div>
                      );
                    })()}
                    {/*
                     * The way, drawn as the view on the toggle says: by area,
                     * as lines beside the other ways, or as the health it costs.
                     * A room in any of them can be picked, for *Walk here*.
                     */}
                    {(() => {
                      const stepList: Omit<RouteStepsProps, 'steps' | 'from' | 'to'> = {
                        // The index past the last step walked: none where every step on screen is.
                        skipped: stopping ? stoppedBefore(shown).steps.length : -1,
                        picked,
                        onPick: setPicked,
                        unfolded,
                        onToggleRun: toggleRun,
                        walkHere: (index) => walk(prefixTo(shown, index)),
                        runHere: (index) => walk(prefixTo(shown, index), true),
                        // Nothing walks the way a gate keeps the character off, any part of it.
                        disabled: !steppable,
                        onPeek: (room, at) => peek(room, at, false),
                        onPeekEnd: onPeekEnd ?? undefined
                      };
                      const above = fetchRows.length > 0 && (
                        <div className="route-fetches">
                          {fetchRows.map(({ key, row }) => (
                            <Fragment key={key}>{row}</Fragment>
                          ))}
                        </div>
                      );
                      switch (view) {
                        case 'legs':
                          return <RouteLegs shown={shown} steps={stepList} stops={fetchRows} />;
                        case 'line':
                          return (
                            <>
                              {above}
                              <RouteLines
                                chosen={chosen}
                                onChoose={setChosen}
                                plan={route}
                                shown={shown}
                                steps={stepList}
                              />
                            </>
                          );
                        case 'forecast':
                          return (
                            <>
                              {above}
                              <RouteForecast plan={route} shown={shown} steps={stepList} />
                            </>
                          );
                        default: {
                          const never: never = view;
                          return never;
                        }
                      }
                    })()}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <RoomMatches
              className="route-matches"
              empty={
                <li className="empty">
                  {reference !== null
                    ? t('cards.route.noRoomByReference', {
                        roomRef: roomId(reference.map, reference.room)
                      })
                    : query.trim().length < tuning().roomSearchMinChars
                      ? t('cards.route.typeMoreChars')
                      : t('cards.route.noRoomByName')}
                </li>
              }
              list={list}
              matches={matches}
              onChoose={choose}
            />
          )}
        </div>
      </form>
    </div>
  );
}
