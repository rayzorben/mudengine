/**
 * What is drawn over the boxes of the route panel's map, in pixels: the line
 * from each box to the next with its command, the arrows up and down between
 * a box's floors, typed exits between two rooms, a loop's numbered stops, and
 * the rooms the way starts and ends in. See `mudengine-ui` › `parts/map.md` ›
 * *The route panel's map*.
 */
import { memo, useMemo } from 'react';

import { t } from '../lib/i18n';
import { linesOf, spotsOf, type BoxLink, type Spot, type Strip } from '../lib/routeBoxes';
import { tuning } from '../lib/tuning';
import type { LoopLap } from '@shared/movement';
import type { RouteStep } from '@shared/world';

export interface RouteBoxLinesProps {
  strip: Strip;
  steps: readonly RouteStep[];
  /** A loop's stops along the steps, and how many steps lead to it; null for a route. */
  lap: { stops: LoopLap['stops']; walkIn: number } | null;
}

const ARROW = { u: '▲', d: '▼' } as const;
/** The strip's marks, in pixels: an arrow's half width, a pin's radius, and a word's room. */
const MARK = { arrow: 6, stair: 8, pin: [8, 11], tag: 20, tagChar: 7.6 } as const;

const pathOf = (points: ReadonlyArray<{ x: number; y: number }>): string =>
  points.map(({ x, y }, index) => `${index === 0 ? 'M' : 'L'}${x},${y}`).join(' ');

function linkWords(link: BoxLink): string {
  if (link.entry === 'up') return `${ARROW.u} ${link.command ?? t('cards.route.map.up')}`;
  if (link.entry === 'down') return `${ARROW.d} ${link.command ?? t('cards.route.map.down')}`;
  return link.command ?? '…';
}

function Tag({
  spot,
  ring,
  bottom,
  kind,
  word
}: {
  spot: Spot;
  ring: number;
  /** The strip's height: a tag that would leave it goes above its room. */
  bottom: number;
  kind: 'start' | 'end';
  word: string;
}) {
  const width = word.length * MARK.tagChar + 14;
  const under = spot.y + ring + 4;
  const y = under + MARK.tag > bottom ? spot.y - ring - 4 - MARK.tag : under;
  return (
    <g className="route-tag" data-kind={kind}>
      <circle cx={spot.x} cy={spot.y} r={ring} />
      <rect height={MARK.tag} rx={6} width={width} x={spot.x - width / 2} y={y} />
      <text x={spot.x} y={y + 14}>
        {word}
      </text>
    </g>
  );
}

function RouteBoxLines({ strip, steps, lap }: RouteBoxLinesProps) {
  const { links, stairs, hops } = useMemo(() => linesOf(strip, steps), [strip, steps]);
  const { first, last } = useMemo(() => spotsOf(strip), [strip]);
  /* The stops in one room share a pin. */
  const pins = useMemo(() => {
    const at = new Map<string, { spot: Spot; places: number[] }>();
    for (const { place, at: step } of lap?.stops ?? []) {
      const spot = first.get(step + (lap?.walkIn ?? 0));
      if (spot === undefined) continue;
      const key = `${spot.x},${spot.y}`;
      const pin = at.get(key) ?? { spot, places: [] };
      pin.places.push(place);
      at.set(key, pin);
    }
    return [...at.values()];
  }, [lap, first]);
  /* The walk to a loop, over the lap's own line. */
  const walkIn = useMemo(() => {
    const parts: Array<[Spot, Spot]> = [];
    for (let step = 1; step <= (lap?.walkIn ?? 0); step += 1) {
      const from = last.get(step - 1);
      const to = first.get(step);
      if (from !== undefined && to !== undefined && from.floor === to.floor) parts.push([from, to]);
    }
    return parts;
  }, [lap, first, last]);
  const ring = Math.max(tuning().routeMapEndPixels, strip.scale * 0.62);
  const [least, most] = MARK.pin;
  const pin = Math.max(least, Math.min(most, strip.scale * 0.42));
  const start = first.get(0);
  const end = lap === null ? last.get(steps.length) : undefined;
  return (
    <>
      <svg className="route-lines" height={strip.height} width={strip.width}>
        {hops.map((hop, index) => (
          <line
            className="route-hop"
            key={index}
            x1={hop.from.x}
            x2={hop.to.x}
            y1={hop.from.y}
            y2={hop.to.y}
          >
            <title>{hop.command}</title>
          </line>
        ))}
        {links.map((link, index) => (
          <g className="route-link" key={index}>
            <path d={pathOf(link.points)} />
            <polygon
              points={`${link.tip.x},${link.tip.y} ${link.tip.x - 11},${link.tip.y - MARK.arrow} ${link.tip.x - 11},${link.tip.y + MARK.arrow}`}
            />
          </g>
        ))}
        {stairs.map((flight, index) => (
          <g className="route-stairs" key={index}>
            <path d={pathOf(flight.between)} />
            {flight.over.map((line, part) => (
              <line key={part} x1={line.x} x2={line.x} y1={line.y1} y2={line.y2} />
            ))}
            <rect
              height={MARK.stair * 2}
              rx={MARK.stair}
              width={flight.ways.length * MARK.stair * 2 + 2}
              x={flight.label.x - flight.ways.length * MARK.stair - 1}
              y={flight.label.y - MARK.stair}
            />
            {flight.ways.map((way, at) => (
              <text
                key={way}
                x={flight.label.x + (at - (flight.ways.length - 1) / 2) * (MARK.stair * 2 - 1)}
                y={flight.label.y + 4}
              >
                {ARROW[way]}
              </text>
            ))}
            {flight.command !== null && (
              <text
                className="route-stairs-word"
                x={flight.label.x + flight.ways.length * MARK.stair + 6}
                y={flight.label.y + 4}
              >
                {flight.command}
              </text>
            )}
          </g>
        ))}
        {walkIn.map(([from, to], index) => (
          <line className="route-walk-in" key={index} x1={from.x} x2={to.x} y1={from.y} y2={to.y} />
        ))}
        {pins.map(({ spot, places }) => {
          const x = spot.x + strip.scale * 0.36;
          const y = spot.y - strip.scale * 0.36;
          const words = places.join('·');
          const width = Math.max(pin * 2, words.length * 6.6 + 8);
          return (
            <g
              className="route-pin"
              data-first={places.includes(1) ? 'true' : undefined}
              key={words}
            >
              <rect height={pin * 2} rx={pin} width={width} x={x - width / 2} y={y - pin} />
              <text x={x} y={y + 4}>
                {words}
              </text>
            </g>
          );
        })}
        {start !== undefined && (
          <Tag
            bottom={strip.height}
            kind="start"
            ring={ring}
            spot={start}
            word={t('cards.route.map.you')}
          />
        )}
        {end !== undefined && (
          <Tag
            bottom={strip.height}
            kind="end"
            ring={ring}
            spot={end}
            word={t('cards.route.map.end')}
          />
        )}
      </svg>
      {links.map((link, index) => (
        <span
          className="route-link-word"
          data-carry={link.entry === 'carry' ? 'true' : undefined}
          key={index}
          style={{ left: link.label.x, top: link.label.y }}
          title={link.entry === 'carry' ? t('cards.route.map.carriesOn') : linkWords(link)}
        >
          {linkWords(link)}
        </span>
      ))}
    </>
  );
}

export default memo(RouteBoxLines);
