import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import BentoCard, { type CardAction, type CardChrome } from './BentoCard';
import MapRouteFinder from './MapRouteFinder';
import { findAction } from './findAction';
import type { TeleportPress, Walker } from '../lib/mapPicture';
import MapView from './MapView';
import RouteSheetView from './RouteSheetView';
import { useFootsteps } from '../hooks/useFootsteps';
import { useIdleReset } from '../hooks/useIdleReset';
import { useRoomMarks } from '../hooks/useRoomMarks';
import { useRoutePreview, type PickedRoom } from '../hooks/useRoutePreview';
import { useWalked, type LoadWalked } from '../hooks/useWalked';
import { useWalkPages, type LoadWalkPage } from '../hooks/useWalkPages';
import { t } from '../lib/i18n';
import { densityFor } from '../lib/mapView';
import { tuning } from '../lib/tuning';
import {
  DEFAULT_MAP_DENSITY,
  DEFAULT_MAP_LEGEND,
  EMPTY_MAP,
  roomPixelsFor,
  type LocalMap,
  type MapLoader
} from '@shared/map';
import type { CharacterState } from '@shared/character';
import type { FoundRoom } from '@shared/destinations';
import type { LoopProgress } from '@shared/loops';
import type { WalkProgress } from '@shared/walk';
import type { RoutePages, WalkPages } from '@shared/routeLegs';
import { roomId, type RoomId } from '@shared/world';
import type { Find } from '@shared/finds';

export interface MapCardProps extends CardChrome {
  character: CharacterState;
  /**
   * The flat map around a room, decorated inside the window the view asks
   * for, measured from its own laid-out box and the zoom it is at (see
   * `windowForView`).
   */
  load: MapLoader;
  /** Rooms by name or `map/room`, for the finder. */
  search(query: string): Promise<FoundRoom[]>;
  /** The preview route between two rooms. See `useRoutePreview`. */
  routeBetween(from: RoomId, to: RoomId): Promise<RoutePages>;
  /** The route this character is walking, paged. See `useWalkPages`. */
  walkPages(): Promise<WalkPages>;
  /** A page of that walk the first answer left out, as the pager turns to it. */
  walkPage: LoadWalkPage;
  /** The rooms this character entered, for the trail behind it. See `useWalked`. */
  walkedRooms: LoadWalked;
  /**
   * Where this character is headed, so the map can draw it.
   *
   * Both, because they answer the question in two different shapes: a route
   * is a list of steps and draws as a line along them, and a loop is a list
   * of *places* and draws as marks on the ones the lap still owes. A loop's
   * leg arrives as the walk, so the two are drawn together rather than one
   * replacing the other — the line is this leg and the marks are the rest of
   * the lap.
   *
   * This character's own, like every other prop here: a pinned float draws
   * the route of the character it belongs to, not the one on screen.
   */
  walk: WalkProgress;
  loop: LoopProgress;
  /**
   * The rooms this realm's find log names, marked with a dot.
   *
   * The realm's, not this character's, so a room a second character searched
   * is marked here too — which is the whole reason the log is kept per realm.
   * See `src/shared/finds.ts`.
   */
  finds: readonly Find[];
  /**
   * Open the loop builder. Null on a pinned float, where the builder is the
   * shown character's and a control that opened it for somebody else would
   * plan on the wrong realm — so the action is not drawn at all.
   */
  onBuild: (() => void) | null;
  /**
   * A pointer came to rest on a room, or left it. Passed straight through to
   * the picture, which owns the dwell; what opens and how long it lingers is
   * the window's. Null on a pinned float, for `onBuild`'s reason.
   */
  onPeek: ((room: RoomId, at: SVGGElement, settled: boolean) => void) | null;
  onPeekEnd: (() => void) | null;
  /**
   * The route panel, on the room a teleport lands in (todo 147): nothing on
   * this side shows what is through a portal, so a press plans the way there.
   * Null on a pinned float, for `onBuild`'s reason, and no teleport is drawn.
   */
  onRouteTo: ((room: RoomId) => void) | null;
}

/**
 * The streets around the character, drawn from the realm data.
 *
 * The data has no coordinates — only which exit leads where — so the layout is
 * derived by walking directions outward from where the character is standing.
 * It is therefore a *projection*, not a floor plan, and the card says how many
 * rooms it could not place rather than drawing a confident picture that is
 * wrong: a MUD is not Euclidean, and two exits can lead to the same place.
 *
 * Looked at through `MapView`, which every map in the client shares: the wheel
 * zooms about the pointer, a drag on the background pans, a pointer at rest
 * on a room opens what the realm knows about it, the neighbourhood fetched is
 * whatever the window can see, and the legend under it keys what is drawn.
 * What is this card's is the centre — always where the character is, so every
 * step recentres the picture — and the zoom, which it keeps as its density
 * setting.
 */
function MapCard({
  character,
  finds,
  load,
  loop,
  onBuild,
  onPeek,
  onPeekEnd,
  onRouteTo,
  routeBetween,
  search,
  walk,
  walkPages,
  walkPage,
  walkedRooms,
  ...chrome
}: MapCardProps) {
  const [map, setMap] = useState<LocalMap>(EMPTY_MAP);
  const rooms = useRoomMarks(finds, character.corpses);
  const teleport = useMemo<TeleportPress | undefined>(
    () => (onRouteTo === null ? undefined : { means: 'route', take: (away) => onRouteTo(away.to) }),
    [onRouteTo]
  );
  const { map: area, number } = character.room;
  const here = area === null || number === null ? null : roomId(area, number);
  const { mapRoomPixelsSparse: sparse, mapRoomPixelsDense: dense } = tuning();
  /*
   * How much of the realm to fit on the card, from the gear in its own action
   * column. Read off `chrome.settings` — already this card's settings for
   * *this* character, addressed the way a pinned float's are — rather than
   * taken as a prop, which would be a second route to the same value.
   *
   * It chooses how small a room may be drawn, not the room count: the count
   * is still measured from the laid-out box, so a map dragged twice as big
   * shows more of the realm at every setting.
   */
  const density = chrome.settings?.value.mapDensity ?? DEFAULT_MAP_DENSITY;
  const legend = chrome.settings?.value.mapLegend ?? DEFAULT_MAP_LEGEND;

  /*
   * The zoom, and the setting are one number read two ways. The wheel moves
   * the zoom at once and writes it into the setting once the hand has
   * stopped (`mapZoomSettleMs`) — a wheel reports a dozen events a second and
   * every write re-lays the workspace out — and the slider moves the setting,
   * which the zoom then follows. A setting that already says what the zoom
   * is, because the zoom just wrote it, moves nothing.
   */
  const [zoom, setZoom] = useState(() => roomPixelsFor(density, sparse, dense));
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const settle = useRef<number | null>(null);
  const pending = useRef<number | null>(null);
  const write = chrome.settings?.onChange;
  const writeRef = useRef(write);
  writeRef.current = write;

  const flush = useCallback((): void => {
    if (settle.current !== null) {
      window.clearTimeout(settle.current);
      settle.current = null;
    }
    const perRoom = pending.current;
    pending.current = null;
    if (perRoom === null || writeRef.current === undefined) return;
    const at = densityFor(perRoom, sparse, dense);
    // Cleared back to nothing where it agrees with the shipped answer, as the
    // slider does: what is stored is what somebody chose.
    writeRef.current({ mapDensity: at === DEFAULT_MAP_DENSITY ? undefined : at });
  }, [sparse, dense]);
  // A zoom still waiting to be written when the card goes is written then.
  useEffect(() => flush, [flush]);

  const onZoom = useCallback(
    (perRoom: number): void => {
      setZoom(perRoom);
      pending.current = perRoom;
      if (settle.current !== null) window.clearTimeout(settle.current);
      settle.current = window.setTimeout(flush, tuning().mapZoomSettleMs);
    },
    [flush]
  );

  useEffect(() => {
    if (densityFor(zoomRef.current, sparse, dense) === density) return;
    // The slider moved: it outranks a wheel still waiting to be written down.
    if (settle.current !== null) window.clearTimeout(settle.current);
    settle.current = null;
    pending.current = null;
    setZoom(roomPixelsFor(density, sparse, dense));
  }, [density, sparse, dense]);

  /*
   * The route preview, and where it puts the eye: the leg on screen, else
   * the room found, else the character. The preview has a
   * zoom of its own, fitted to each leg, so paging through a route never
   * writes the card's density. With no preview, a page of the walk turned to
   * ahead of the character is drawn the same way; the page being walked is
   * the live map.
   */
  const preview = useRoutePreview(routeBetween, here);
  const walking = useWalkPages(walkPages, walkPage, walk);
  const ahead =
    preview.to === null && walking.shown !== null ? walking.legs[walking.shown] : undefined;
  const leg = preview.legs[preview.leg] ?? ahead ?? null;
  const [legZoom, setLegZoom] = useState(zoom);
  const fit = useMemo(() => (leg === null ? null : new Set(leg.rooms)), [leg]);
  const legEnd = useMemo(() => (leg === null ? [] : leg.rooms.slice(-1)), [leg]);
  /*
   * The room the picture was on when the hand last moved it (a pan, the
   * wheel, a look up or down), so the character's steps no longer move it
   * (user, 2026-12-06). Null while the map is live and follows the character.
   */
  const [usedAt, setUsedAt] = useState<RoomId | null>(null);
  const centre = leg?.rooms[0] ?? preview.to?.id ?? usedAt ?? here;
  /*
   * Held: the picture is on a room the player picked or a page turned to
   * ahead, so the character's steps no longer move it. Said on the glyph and
   * in the badge, and let go after `mapFinderIdleMs` with no hand on the
   * finder, since a map that stopped following with nothing on screen saying
   * why read as a map that had stopped updating.
   */
  const held = preview.to !== null || walking.shown !== null || usedAt !== null;
  const [home, setHome] = useState(0);
  const { clear, find } = preview;
  const { follow } = walking;
  /*
   * The find field stays folded until the search glyph asks for it, so the
   * map keeps the row. A room found keeps its row and a route its pager when
   * the field folds; their own close, the locate button or the idle clock
   * ends them. The glyph pressed again finds another room, so it lets the
   * found one go.
   */
  const [finding, setFinding] = useState(false);
  const openFinder = useCallback(
    (open: boolean): void => {
      if (open) clear();
      setFinding(open);
    },
    [clear]
  );
  // A room picked folds the field, so the glyph's next press is a new find.
  const findRoom = useCallback(
    (room: PickedRoom): void => {
      find(room);
      setFinding(false);
    },
    [find]
  );
  const { returnFocus } = chrome;
  // Center on my room ends the hold whole: the preview, the page ahead and the fields.
  const locate = useCallback((): void => {
    clear();
    follow();
    setFinding(false);
    setUsedAt(null);
    setHome((count) => count + 1);
  }, [clear, follow]);
  // The character the map follows: its name, its last rooms, and the way back to it.
  const steps = useFootsteps(here, tuning().mapFootsteps);
  const walked = useWalked(walkedRooms, here, loop, chrome.settings?.value);
  const walker = useMemo<Walker>(
    () => ({ name: character.name, steps, home: locate, walked }),
    [character.name, steps, locate, walked]
  );
  // The idle fold is the glyph's fold: a caret left in a field goes back to the terminal.
  const letGo = useCallback((): void => {
    locate();
    returnFocus?.();
  }, [locate, returnFocus]);
  const touch = useIdleReset(held || finding, () => tuning().mapFinderIdleMs, letGo);
  // Picking, paging and folding are the hand on it too; `preview.leg` is the page.
  useEffect(touch, [
    touch,
    preview.to,
    preview.routed,
    preview.from,
    preview.leg,
    walking.shown,
    finding
  ]);
  // The hand on the picture holds it where it is, and every touch starts the minute again.
  // A preview or a page ahead already holds the picture on its own room.
  const following = leg === null && preview.to === null && walking.shown === null;
  const use = useCallback((): void => {
    if (following) setUsedAt((current) => current ?? here);
    touch();
  }, [following, here, touch]);
  const actions = useMemo((): CardAction[] => {
    const find = findAction(t('cards.map.finder.open'), finding, openFinder, returnFocus, held);
    const recentre: CardAction[] =
      here === null
        ? []
        : [
            // Lit while the map is held, so not being live is said where going back is.
            {
              id: 'locate',
              label: t('cards.map.finder.locate'),
              name: t('cards.map.finder.locateName'),
              icon: 'crosshair',
              run: locate,
              pressed: held
            }
          ];
    const build: CardAction[] =
      onBuild === null
        ? []
        : [
            {
              id: 'build',
              label: t('cards.map.buildAction'),
              name: t('cards.map.buildName'),
              icon: 'flag',
              run: onBuild
            }
          ];
    return [find, ...recentre, ...build];
  }, [finding, held, here, locate, onBuild, openFinder, returnFocus]);

  /* One element for as long as the reason holds, so the view's memo holds too. */
  const empty = useMemo(
    () => (
      <div className="empty">
        {centre === null ? t('cards.map.emptyNoLocation') : t('cards.map.emptyNoWorldData')}
      </div>
    ),
    [centre]
  );

  /*
   * A sheet's floors are cropped, so it folds nothing and counts what it
   * draws, once each: a line cut at a map's edge shows its room on both floors.
   */
  const shown = useMemo(() => {
    if (!leg?.sheet) return map;
    const cells = new Map(
      leg.sheet.floors.flatMap((floor) => floor.map.cells).map((cell) => [cell.id, cell])
    );
    return { ...EMPTY_MAP, cells: [...cells.values()], placed: cells.size };
  }, [leg, map]);
  const count =
    shown.dropped > 0 ? (
      <span className="chip warn" title={t('cards.map.badgeTooltipDropped')}>
        {t('cards.map.badgeFoldedCount', {
          roomCount: shown.placed,
          droppedCount: shown.dropped
        })}
      </span>
    ) : (
      <span className="chip off">{t('cards.map.badgeRoomCount', { roomCount: shown.placed })}</span>
    );
  const badge =
    held && here !== null ? (
      <>
        <span
          className="chip warn map-held"
          title={t('cards.map.heldTooltip', {
            seconds: Math.round(tuning().mapFinderIdleMs / 1000)
          })}
        >
          {t('cards.map.held')}
        </span>
        {count}
      </>
    ) : here === null ? (
      <>
        <span className="chip warn map-unknown" title={t('cards.map.roomUnknownTooltip')}>
          {t('cards.map.roomUnknown')}
        </span>
        {count}
      </>
    ) : character.room.resolvedBy === 'remembered' ? (
      <>
        <span className="chip off map-remembered" title={t('cards.map.lastKnownTooltip')}>
          {t('cards.map.lastKnown')}
        </span>
        {count}
      </>
    ) : (
      count
    );

  return (
    <BentoCard
      {...chrome}
      actions={actions}
      badge={badge}
      className="map-card"
      copyable={false}
      scroll
      title={t('cards.map.title')}
    >
      {/*
       * The picture, always present — including while there is nothing to
       * draw, so the view keeps its measured size across the moment it is
       * told where the character is. Its box and the legend under it are
       * `MapView`'s own, so this card and every other map are one picture
       * with one key.
       *
       * Clicking a room opens what the realm knows about it, and the walk is
       * a button on that panel; it does not walk one, and it does not plan one
       * either. Showing the facts first is the whole reason walking is a
       * separate, deliberate action — a bare map click is the easiest possible
       * way to send a character somewhere by accident.
       */}
      <MapRouteFinder
        finding={finding}
        onActivity={touch}
        onDone={returnFocus}
        onFind={findRoom}
        placed={here !== null}
        preview={preview}
        search={search}
        walk={walking}
        walkingTo={walk.destination ?? ''}
      />
      {leg?.sheet ? (
        <RouteSheetView
          legend={legend}
          onPeek={onPeek ?? undefined}
          onPeekEnd={onPeekEnd ?? undefined}
          rooms={rooms}
          sheet={leg.sheet}
          stops={legEnd}
          you={here}
        />
      ) : (
        <MapView
          centre={centre}
          empty={empty}
          fit={fit}
          home={home}
          legend={legend}
          load={load}
          name="map"
          onLoaded={setMap}
          onPeek={onPeek ?? undefined}
          onPeekEnd={onPeekEnd ?? undefined}
          onTeleport={teleport}
          onUse={use}
          walker={walker}
          onZoom={leg === null ? onZoom : setLegZoom}
          rooms={rooms}
          {...(leg === null
            ? {
                path: walk.path,
                stops: loop.remainingStops,
                zoom,
                // Held, the loud ring stays on the character's own room.
                ...(usedAt === null ? {} : { focus: 'centre' as const, you: here })
              }
            : {
                path: leg.rooms,
                stops: legEnd,
                zoom: legZoom,
                focus: 'centre' as const,
                you: here
              })}
        />
      )}
    </BentoCard>
  );
}

export default memo(MapCard);
