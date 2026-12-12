/**
 * The exit compass: every map's rooms drawn as tiles, the default since the
 * user chose it (2026-12-06, the C3 mockup). Each tile has a ray for every
 * way out on the plane and a dim point where there is none, so n, ne and the
 * rest read off the room itself; a door, gate or trap is a chip on the
 * corridor and colours that way's ray at both ends. What a room is (a shop,
 * a lair) and its ways up, down and through a teleport sit in a corner with no
 * exit, touching the tile, so nothing drawn covers a way out. The room stood in is
 * larger, ringed, sonar-ringed, its corridors lit and each named.
 *
 * Takes `PictureProps`, as `Picture` (the classic shapes) does; `ui.mapStyle`
 * picks between them. The class contract the smoke reads is the classic one:
 * `.map-room[data-kind]` > `.map-shape`, `.map-you`, `.map-onroute`,
 * `.map-stop`, `.map-links line`, `.map-away[data-kind][data-room]`. See
 * `mudengine-ui` › `parts/map.md`, *The exit compass*.
 */
import { memo, useEffect, useMemo, useRef, type KeyboardEvent } from 'react';

import BossBadge, { BossMark } from './BossBadge';
import { CorpseKey, CorpseMark } from './CorpseMark';
import { BentKey } from './MapBentKey';
import MapGlyph from './MapGlyph';
import { NameFlag } from './MapWalker';
import {
  awayCorners,
  blockedWays,
  COMPASS,
  cornerAt,
  cornersFor,
  directionTo,
  headingPoints,
  placeOf,
  TILE,
  type Corner,
  type PlaceGlyph
} from '../lib/compass';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { obstacleGlyph } from '../lib/mapGlyphs';
import {
  arrowAt,
  MARKS,
  pressOf,
  roomHandlers,
  trapPoints,
  type AwayPress,
  type PictureProps
} from '../lib/mapPicture';
import { revealed, tileSideAt, type RevealTiers } from '../lib/mapReveal';
import { BOSS_STATES, type BossState } from '../lib/respawn';
import { tuning } from '../lib/tuning';
import { VORTEX_DOT, vortexArms } from '../lib/vortex';
import type { MapAway, MapBoss, MapNode } from '@shared/map';
import type { SurvivalLevel } from '@shared/survival';

/** One thing a room sets in a corner: a way off the plane, what kind of place it is, or its boss. */
type CornerItem =
  | { kind: 'away'; away: MapAway; press: AwayPress }
  | { kind: 'place'; place: PlaceGlyph }
  | { kind: 'boss'; boss: MapBoss; killed: number | null };

export const CompassPicture = memo(function CompassPicture({
  corpses,
  corpseScale = 1,
  detail = 'full',
  reveal = 1,
  hues,
  drawing,
  focus,
  found,
  marks,
  onLook,
  onTeleport,
  onChoose,
  onPeek,
  onPeekEnd,
  trail,
  you,
  walker
}: PictureProps) {
  // The one dwell timer, as on the classic picture (`roomHandlers`).
  const dwell = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(dwell.current), []);
  const plain = detail === 'plain';
  const blocked = useMemo(() => blockedWays(drawing), [drawing]);
  const loudOf = (node: MapNode): boolean => (focus === 'centre' ? you === node.id : node.here);
  const loud = drawing.nodes.find(loudOf);
  /*
   * Zoomed out, the tiles come in a few at a time (`revealed`). A room a mark
   * is on keeps its tile at every zoom: the one stood in, the route and the
   * lap's stops, the builder's rings.
   */
  const {
    mapRevealFork: fork,
    mapRevealDeadEnd: deadEnd,
    mapRevealLair: lair,
    mapRevealBetween: between,
    mapRevealBetweenSteps: betweenSteps
  } = tuning();
  const tiers: RevealTiers = { fork, deadEnd, lair, between, betweenSteps };
  const tiled =
    !plain || reveal >= 1
      ? drawing.nodes
      : drawing.nodes.filter(
          (node) =>
            revealed(node, reveal, tiers) ||
            loudOf(node) ||
            trail.rooms.has(node.id) ||
            trail.stops.has(node.id) ||
            (marks !== undefined &&
              (marks.start === node.id || marks.picks.has(node.id) || marks.through.has(node.id)))
        );
  const tile = plain ? tileSideAt(reveal) : TILE.side;
  // The ring that says *you*, and the sonar, are the character's; the route
  // panel's loud room is the destination and is only ringed.
  const sonar = loud !== undefined && focus !== 'destination';
  const lit = useMemo(
    () =>
      loud === undefined
        ? []
        : drawing.links.filter((link) => link.from === loud.id || link.to === loud.id),
    [drawing, loud]
  );
  const corpseNodes =
    corpses.length === 0 ? [] : drawing.nodes.filter((node) => corpses.includes(node.id));
  // The rooms the character last walked through that this map shows, oldest first.
  const steps = useMemo(() => {
    if (walker === null || walker.steps.length === 0) return [];
    const at = new Map(drawing.nodes.map((node) => [node.id, node]));
    return walker.steps.flatMap((id) => at.get(id) ?? []);
  }, [walker, drawing]);
  // Which way it last moved: from the last room walked through, a neighbour, into this one.
  const came = steps.at(-1);
  const facing =
    sonar && came !== undefined && loud !== undefined && directionTo(came, loud) !== null
      ? Math.atan2(loud.y - came.y, loud.x - came.x)
      : null;

  return (
    <>
      {/* Corridors as tunnels, under everything. Zoomed out they are the area's ribbon (`AreaRibbons`). */}
      <g className="map-links">
        {!plain &&
          drawing.links.map((link, index) => (
            <line
              data-bent={link.bent}
              data-kind={link.obstacle?.kind}
              key={index}
              x1={link.x1}
              x2={link.x2}
              y1={link.y1}
              y2={link.y2}
            >
              {link.obstacle && <title>{link.obstacle.detail}</title>}
            </line>
          ))}
      </g>

      {/* The ways out of the room stood in, lit. */}
      {sonar && (
        <g className="map-lit">
          {lit.map((link, index) => (
            <line key={index} x1={link.x1} x2={link.x2} y1={link.y1} y2={link.y2} />
          ))}
        </g>
      )}

      <g className="map-trail">
        {trail.legs.map((leg, index) => (
          <g data-band={leg.band} key={index}>
            <line x1={leg.x1} x2={leg.x2} y1={leg.y1} y2={leg.y2} />
            <polygon className="map-trail-arrow" points={arrowAt(leg)} />
          </g>
        ))}
      </g>

      {/* Where the character came from: its last rooms, fading with age. */}
      {sonar && steps.length > 0 && (
        <g className="map-steps">
          {/* Not under the room stood in, which a walk back into it would otherwise mark. */}
          {steps.map((node, index) =>
            node.id === loud?.id ? null : (
              <circle
                cx={node.x}
                cy={node.y}
                key={`${node.id}:${index}`}
                opacity={0.25 + (0.6 * (index + 1)) / steps.length}
                r={1.1}
              />
            )
          )}
        </g>
      )}

      {/* What stands in a corridor, as a chip on it: the hazard triangle for a trap. */}
      <g className="map-chips">
        {!plain &&
          drawing.links.map((link, index) => {
            const obstacle = link.obstacle;
            if (obstacle === undefined) return null;
            const mx = (link.x1 + link.x2) / 2;
            const my = (link.y1 + link.y2) / 2;
            if (obstacle.kind === 'trap') {
              return (
                <polygon
                  className="map-trap"
                  data-kind="trap"
                  key={index}
                  points={trapPoints(mx, my)}
                >
                  <title>{obstacle.detail}</title>
                </polygon>
              );
            }
            return (
              <g className="map-chip" data-kind={obstacle.kind} key={index}>
                <title>{obstacle.detail}</title>
                <rect height={2.8} rx={1.4} width={3.4} x={mx - 1.7} y={my - 1.4} />
                <MapGlyph name={obstacleGlyph(obstacle.kind)} size={2.2} x={mx} y={my} />
              </g>
            );
          })}
      </g>

      {tiled.map((node) => {
        // Zoomed out a tile keeps its kind's tint, which is how a shop or a lair is told with no badge.
        const kind = node.kind;
        const isLoud = loudOf(node);
        const side = isLoud && sonar ? Math.max(TILE.here, tile) : tile;
        const half = side / 2;
        const handlers = roomHandlers(node, { onChoose, onPeek, onPeekEnd }, dwell);
        const ways = blocked.get(node.id);
        return (
          <g
            aria-label={handlers.label}
            className="map-room"
            data-hue={plain ? hues?.get(node.id) : undefined}
            data-kind={kind}
            data-odds={kind === 'lair' ? node.odds : undefined}
            data-place={kind === 'shop' ? node.place : undefined}
            data-room={node.id}
            key={node.id}
            {...handlers.props}
          >
            {marks === undefined && trail.rooms.has(node.id) && (
              <circle
                className="map-onroute"
                cx={node.x}
                cy={node.y}
                r={half + MARKS.onroute.over}
                strokeWidth={MARKS.onroute.stroke}
              />
            )}
            {trail.stops.has(node.id) && !node.here && (
              <circle
                className="map-stop"
                cx={node.x}
                cy={node.y}
                r={half + MARKS.stop.over}
                strokeWidth={MARKS.stop.stroke}
              />
            )}
            {marks !== undefined && marks.start === node.id && (
              <circle
                className="map-start"
                cx={node.x}
                cy={node.y}
                r={half + MARKS.start.over}
                strokeWidth={MARKS.start.stroke}
              />
            )}
            {marks !== undefined && marks.start !== node.id && marks.picks.has(node.id) && (
              <circle
                className="map-pick"
                cx={node.x}
                cy={node.y}
                r={half + MARKS.pick.over}
                strokeWidth={MARKS.pick.stroke}
              />
            )}
            {marks !== undefined &&
              marks.start !== node.id &&
              !marks.picks.has(node.id) &&
              marks.through.has(node.id) && (
                <circle
                  className="map-through"
                  cx={node.x}
                  cy={node.y}
                  r={half + MARKS.through.over}
                  strokeWidth={MARKS.through.stroke}
                />
              )}
            {isLoud && sonar && (
              <>
                <circle className="map-sonar" cx={node.x} cy={node.y} r={half + 0.6} />
                <circle
                  className="map-sonar"
                  cx={node.x}
                  cy={node.y}
                  data-late="true"
                  r={half + 0.6}
                />
              </>
            )}
            {isLoud && (
              <circle
                className="map-you"
                cx={node.x}
                cy={node.y}
                r={half + MARKS.you.over}
                strokeWidth={MARKS.you.stroke}
              />
            )}
            <rect
              className="map-shape"
              height={side}
              rx={side * 0.2}
              width={side}
              x={node.x - half}
              y={node.y - half}
            />
            {!plain &&
              COMPASS.map(({ dir, dx, dy }) => {
                const k = Math.hypot(dx, dy);
                const ux = dx / k;
                const uy = dy / k;
                if (!node.exits.includes(dir)) {
                  return (
                    <circle
                      className="map-ray-none"
                      cx={node.x + ux * half * 0.62}
                      cy={node.y + uy * half * 0.62}
                      key={dir}
                      r={0.22}
                    />
                  );
                }
                // A diagonal reaches into the tile's corner, an edge ray to its edge.
                const reach = (k > 1 ? half * 1.25 : half) * 0.96;
                return (
                  <line
                    className="map-ray"
                    data-kind={ways?.get(dir)}
                    key={dir}
                    x1={node.x + ux * side * 0.1}
                    x2={node.x + ux * reach}
                    y1={node.y + uy * side * 0.1}
                    y2={node.y + uy * reach}
                  />
                );
              })}
            {!plain && !isLoud && <circle className="map-hub" cx={node.x} cy={node.y} r={0.42} />}
            {!plain && found.has(node.id) && (
              <circle className="map-find" cx={node.x + half} cy={node.y - half} r={0.8} />
            )}
            {!plain && node.safe === true && (
              <circle className="map-safe" cx={node.x - half} cy={node.y + half} r={0.8} />
            )}
          </g>
        );
      })}

      {/* Each way out of the room stood in, named on its corridor. */}
      {!plain && sonar && loud !== undefined && (
        <g className="map-exit-names">
          {lit.map((link) => {
            const from =
              link.from === loud.id ? link : { x1: link.x2, y1: link.y2, x2: link.x1, y2: link.y1 };
            const dir = directionTo({ x: from.x1, y: from.y1 }, { x: from.x2, y: from.y2 });
            if (dir === null) return null;
            const x = from.x1 + (from.x2 - from.x1) * 0.56;
            const y = from.y1 + (from.y2 - from.y1) * 0.56;
            const w = 1.4 + dir.length * 1.2;
            return (
              <g key={`${link.from}|${link.to}`}>
                <rect height={2.4} rx={1.2} width={w} x={x - w / 2} y={y - 1.2} />
                <text textAnchor="middle" x={x} y={y + 0.62}>
                  {dir}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {/* What sits in a room's corners, after every room so no neighbour covers it. */}
      {!plain &&
        drawing.nodes.map((node) => {
          const ways: CornerItem[] =
            onLook === undefined
              ? []
              : (node.away ?? []).flatMap((away): CornerItem[] => {
                  const press = pressOf(away, node.id, onLook, onTeleport);
                  return press === null ? [] : [{ kind: 'away', away, press }];
                });
          const place = placeOf(node);
          const items: CornerItem[] = [
            // The boss first: it is what a player looks at a room for.
            ...(node.boss === undefined
              ? []
              : [{ kind: 'boss' as const, boss: node.boss, killed: node.bossKilled ?? null }]),
            ...ways,
            ...(place === null ? [] : [{ kind: 'place' as const, place }])
          ];
          if (items.length === 0) return null;
          const placed = cornersFor(node.exits, items, (item) =>
            item.kind === 'away' ? awayCorners(item.away) : ['ne', 'nw', 'se', 'sw']
          );
          const side = loudOf(node) && sonar ? TILE.here : TILE.side;
          return (
            <g className="map-corners" key={node.id}>
              {placed.map(({ item, corner }) => {
                switch (item.kind) {
                  case 'away':
                    return (
                      <CornerAway
                        away={item.away}
                        corner={corner}
                        key={`${item.away.kind}:${item.away.to}`}
                        node={node}
                        press={item.press}
                        side={side}
                      />
                    );
                  case 'place':
                    return (
                      <CornerPlace
                        corner={corner}
                        key="place"
                        node={node}
                        odds={node.odds}
                        place={item.place}
                        side={side}
                      />
                    );
                  case 'boss':
                    return (
                      <BossBadge
                        at={badgeAt(node, corner, side)}
                        boss={item.boss}
                        key="boss"
                        killed={item.killed}
                        size={TILE.badge}
                      />
                    );
                  default: {
                    const never: never = item;
                    return never;
                  }
                }
              })}
            </g>
          );
        })}

      {/* Zoomed out, a boss is still marked, never smaller than at the slider's middle, as a corpse is. */}
      {plain &&
        drawing.nodes.map((node) =>
          node.boss === undefined ? null : (
            <BossBadge
              at={node}
              boss={node.boss}
              key={`boss:${node.id}`}
              killed={node.bossKilled ?? null}
              size={TILE.badge * corpseScale}
            />
          )
        )}

      {/* Which way the character last moved, over its tile, and its name above it. */}
      {sonar && loud !== undefined && facing !== null && (
        <polygon
          className="map-heading"
          points={headingPoints(loud, facing, (TILE.here / 2) * 0.62)}
        />
      )}
      {!plain && sonar && loud !== undefined && walker?.name && (
        <NameFlag name={walker.name} node={loud} />
      )}

      {corpseNodes.map((node) => (
        <CorpseMark key={node.id} ring={MARKS.corpse} scale={corpseScale} x={node.x} y={node.y} />
      ))}
    </>
  );
});

/**
 * Where a corner's badge sits: touching the tile's corner, and on the larger
 * tile of the room stood in, out past it by as much as that tile is larger.
 */
function badgeAt(node: MapNode, corner: Corner, side: number) {
  return cornerAt(node, corner, TILE.out + (side - TILE.side) / 2);
}

/** What kind of place a room is, as a badge in a corner with no exit. */
function CornerPlace({
  corner,
  node,
  odds,
  place,
  side
}: {
  corner: Corner;
  node: MapNode;
  odds: SurvivalLevel | undefined;
  place: PlaceGlyph;
  side: number;
}) {
  const at = badgeAt(node, corner, side);
  return (
    <g className="map-badge" data-odds={place === 'lair' ? odds : undefined} data-place={place}>
      <circle cx={at.x} cy={at.y} r={TILE.badge / 2} />
      <MapGlyph name={place} size={TILE.badge * 0.62} x={at.x} y={at.y} />
    </g>
  );
}

/**
 * A way up, down or through a teleport, as a control in a corner: up on a top
 * corner, down on a bottom one. Pressing up or down looks at where it comes
 * out; a teleport is the surface's press (todo 147). The title says which.
 */
function CornerAway({
  away,
  corner,
  node,
  press,
  side
}: {
  away: MapAway;
  corner: Corner;
  node: MapNode;
  press: AwayPress;
  side: number;
}) {
  const at = badgeAt(node, corner, side);
  const half = TILE.badge / 2;
  const { label, take } = press;
  return (
    <g
      className="map-away"
      data-gated={away.obstacle === undefined ? undefined : away.obstacle.kind}
      data-kind={away.kind}
      data-room={node.id}
      onClick={(event) => {
        // The room underneath is a control too; a way out is not a click on it.
        event.stopPropagation();
        take();
      }}
      onKeyDown={(event: KeyboardEvent<SVGGElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        take();
      }}
      onMouseDown={keepFocus}
      role="button"
      tabIndex={0}
    >
      <title>{label}</title>
      {away.kind === 'teleport' ? (
        <>
          <circle className="map-away-box" cx={at.x} cy={at.y} r={half} />
          <path
            className="map-away-glyph"
            d={vortexArms(at.x, at.y, half * 0.78)}
            strokeWidth={0.4}
          />
          <circle className="map-away-dot" cx={at.x} cy={at.y} r={half * 0.78 * VORTEX_DOT} />
        </>
      ) : (
        <>
          <rect
            className="map-away-box"
            height={TILE.badge}
            rx={TILE.badge * 0.26}
            width={TILE.badge}
            x={at.x - half}
            y={at.y - half}
          />
          <MapGlyph
            name={away.kind === 'up' ? 'up' : 'down'}
            size={TILE.badge * 0.8}
            x={at.x}
            y={at.y}
          />
        </>
      )}
      {away.obstacle !== undefined && (
        <circle
          className="map-away-lock"
          cx={at.x + half * 0.85}
          cy={at.y - half * 0.85}
          r={0.75}
        />
      )}
    </g>
  );
}

/** The compass's own keys, in the classic legend's three groups. */
export function CompassKeys({ builder }: { builder: boolean }) {
  const lairKeys: Array<{ odds: SurvivalLevel | undefined; label: string }> = [
    { odds: 'safe', label: t('cards.map.legendLairSafe') },
    { odds: 'risky', label: t('cards.map.legendLairRisky') },
    { odds: 'deadly', label: t('cards.map.legendLairDeadly') },
    { odds: undefined, label: t('cards.map.legendLair') }
  ];
  const bossLabel: Record<BossState, string> = {
    due: t('cards.map.legendBossDue'),
    killed: t('cards.map.legendBossKilled'),
    unknown: t('cards.map.legendBossUnknown')
  };
  const bossKeys = BOSS_STATES.map((state) => ({ state, label: bossLabel[state] }));
  const places: Array<{ place: Exclude<PlaceGlyph, 'lair'>; label: string }> = [
    { place: 'shop', label: t('cards.map.place.shop') },
    { place: 'bank', label: t('cards.map.place.bank') },
    { place: 'temple', label: t('cards.map.place.temple') },
    { place: 'tavern', label: t('cards.map.place.tavern') },
    { place: 'trainer', label: t('cards.map.place.trainer') },
    { place: 'inn', label: t('cards.map.place.inn') }
  ];
  const tile = <rect className="map-shape" height="5" rx="1" width="5" x="-2.5" y="-2.5" />;
  const badge = (place: PlaceGlyph, odds?: SurvivalLevel) => (
    <g className="map-badge" data-odds={odds} data-place={place}>
      <circle cx="0" cy="0" r="4" />
      <MapGlyph name={place} size={5} x={0} y={0} />
    </g>
  );
  return (
    <>
      <span className="map-legend-group">{t('cards.map.legendGroupHere')}</span>
      <span data-kind="here">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <circle className="map-you" cx="0" cy="0" r="5.2" />
          <g className="map-room" data-kind="here">
            <rect className="map-shape" height="6" rx="1.2" width="6" x="-3" y="-3" />
          </g>
        </svg>
        {t('cards.map.legendYou')}
      </span>
      {!builder && (
        <>
          <span data-kind="corpse">
            <CorpseKey />
            {t('cards.map.legendCorpse')}
          </span>
          <span data-kind="route">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <g className="map-trail">
                <line x1="-5" x2="5" y1="0" y2="0" />
                <polygon
                  className="map-trail-arrow"
                  points={arrowAt({ x1: -5, y1: 0, x2: 5, y2: 0 }, 2.4)}
                />
              </g>
              <circle className="map-onroute" cx="0" cy="0" r="4.2" />
              {tile}
            </svg>
            {t('cards.map.legendRoute')}
          </span>
          <span data-kind="stop">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <circle className="map-stop" cx="0" cy="0" r="5" />
              {tile}
            </svg>
            {t('cards.map.legendStop')}
          </span>
          <span data-kind="steps">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <g className="map-steps">
                <circle cx="-3.6" cy="0" opacity="0.35" r="1.3" />
                <circle cx="0" cy="0" opacity="0.6" r="1.3" />
                <circle cx="3.6" cy="0" opacity="0.85" r="1.3" />
              </g>
            </svg>
            {t('cards.map.legendSteps')}
          </span>
        </>
      )}
      {builder && (
        <>
          <span data-kind="start">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <circle className="map-start" cx="0" cy="0" r="5" />
              {tile}
            </svg>
            {t('cards.map.legendStart')}
          </span>
          <span data-kind="pick">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <circle className="map-pick" cx="0" cy="0" r="4.6" />
              {tile}
            </svg>
            {t('cards.map.legendPick')}
          </span>
          <span data-kind="through">
            <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
              <circle className="map-through" cx="0" cy="0" r="4.6" />
              {tile}
            </svg>
            {t('cards.map.legendThrough')}
          </span>
        </>
      )}
      <span className="map-legend-group">{t('cards.map.legendGroupRooms')}</span>
      <span data-kind="exits">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          {tile}
          <line className="map-ray" x1="0" x2="0" y1="-0.5" y2="-2.4" />
          <line className="map-ray" x1="0.4" x2="2.9" y1="0.4" y2="2.9" />
          <circle className="map-ray-none" cx="-1.6" cy="0" r="0.3" />
        </svg>
        {t('cards.map.legendExits')}
      </span>
      <span data-kind="find">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          {tile}
          <circle className="map-find" cx="2.5" cy="-2.5" r="1.4" />
        </svg>
        {t('cards.map.legendFind')}
      </span>
      <span data-kind="safe">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          {tile}
          <circle className="map-safe" cx="-2.5" cy="2.5" r="1.4" />
        </svg>
        {t('cards.map.legendSafe')}
      </span>
      {places.map(({ place, label }) => (
        <span data-kind={place} key={place}>
          <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
            {badge(place)}
          </svg>
          {label}
        </span>
      ))}
      {lairKeys.map(({ odds, label }) => (
        <span data-kind="lair" data-odds={odds} key={label}>
          <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
            {badge('lair', odds)}
          </svg>
          {label}
        </span>
      ))}
      {bossKeys.map(({ state, label }) => (
        <span data-kind="boss" data-state={state} key={state}>
          <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
            <BossMark at={{ x: 0, y: 0 }} r={3.6} share={0.6} state={state} />
          </svg>
          {label}
        </span>
      ))}
      <span className="map-legend-group">{t('cards.map.legendGroupWays')}</span>
      <span data-kind="look">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-away">
            <rect className="map-away-box" height="8" rx="2" width="8" x="-4" y="-4" />
            <MapGlyph name="up" size={6.5} x={0} y={0} />
          </g>
        </svg>
        {t('cards.map.legendLook')}
      </span>
      <span data-kind="teleport">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-away">
            <circle className="map-away-box" cx="0" cy="0" r="4.6" />
            <path className="map-away-glyph" d={vortexArms(0, 0, 3.6)} strokeWidth={0.8} />
            <circle className="map-away-dot" cx="0" cy="0" r={3.6 * VORTEX_DOT} />
          </g>
        </svg>
        {t('cards.map.legendTeleport')}
      </span>
      <span data-kind="gated">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-away" data-gated="door">
            <rect className="map-away-box" height="8" rx="2" width="8" x="-4" y="-4" />
            <MapGlyph name="up" size={6.5} x={0} y={0} />
            <circle className="map-away-lock" cx="3.4" cy="-3.4" r="1.6" />
          </g>
        </svg>
        {t('cards.map.legendGated')}
      </span>
      <span data-kind="door">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-chip" data-kind="door">
            <rect height="7" rx="3.5" width="9" x="-4.5" y="-3.5" />
            <MapGlyph name="door" size={5.6} x={0} y={0} />
          </g>
        </svg>
        {t('cards.map.legendShut')}
      </span>
      <span data-kind="hidden">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="map-chip" data-kind="hidden">
            <rect height="7" rx="3.5" width="9" x="-4.5" y="-3.5" />
            <MapGlyph name="hidden" size={5.6} x={0} y={0} />
          </g>
        </svg>
        {t('cards.map.legendHidden')}
      </span>
      <BentKey />
      <span data-kind="trap">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <polygon className="map-trap" points={trapPoints(0, 0.6, 2.2)} />
        </svg>
        {t('cards.map.legendTrap')}
      </span>
    </>
  );
}
