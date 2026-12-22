/*
 * The loop builder's marks, drawn the same on both pictures (`CompassPicture`,
 * the classic `Picture`): the way as thin strokes with an arrow each, two
 * lanes where a corridor is walked both ways, a numbered pin on every stop
 * and a small dot for the character. See `mudengine-ui` › `parts/map.md`.
 */
import { memo, useMemo } from 'react';

import { walksBack } from '../lib/builder';
import { BUILDER_MARKS, builderWay } from '../lib/builderWay';
import { t } from '../lib/i18n';
import { arrowAt, MARKS, type BuilderMarks } from '../lib/mapPicture';
import type { MapDrawing } from '@shared/map';
import type { RoomId } from '@shared/world';

/** The way, under the rooms: a leg walking back over an earlier one in the pending hue. */
export const BuilderWayLines = memo(function BuilderWayLines({
  drawing,
  marks
}: {
  drawing: MapDrawing;
  marks: BuilderMarks;
}) {
  const strokes = useMemo(() => builderWay(drawing, marks.legs), [drawing, marks.legs]);
  const back = useMemo(() => walksBack(marks.legs), [marks.legs]);
  return (
    <g className="builder-way" data-lit={marks.lit === null ? undefined : 'true'}>
      {strokes.map((stroke, index) => (
        <g
          data-back={back[stroke.leg] === true ? 'true' : undefined}
          data-home={marks.home === stroke.leg ? 'true' : undefined}
          data-leg={stroke.leg}
          data-lit={marks.lit === stroke.leg ? 'true' : undefined}
          key={index}
        >
          <line x1={stroke.x1} x2={stroke.x2} y1={stroke.y1} y2={stroke.y2} />
          <polygon points={arrowAt(stroke, 1.1)} />
        </g>
      ))}
    </g>
  );
});

/** The builder's keys, the same in both pictures' legends, in place of their `you` and route keys. */
export function BuilderKeys() {
  const pin = (place: number) => (
    <g className="builder-pin" data-first={place === 1 ? 'true' : undefined}>
      <circle cx="0" cy="0" r="4.4" />
      <text fontSize="6" x="0" y="0">
        {place}
      </text>
    </g>
  );
  const lane = (y: number, back: boolean, from: number, to: number) => (
    <g data-back={back ? 'true' : undefined}>
      <line x1={from} x2={to} y1={y} y2={y} />
      <polygon points={arrowAt({ x1: from, y1: y, x2: to, y2: y }, 1.8)} />
    </g>
  );
  return (
    <>
      <span data-kind="you">
        <svg aria-hidden="true" className="key" viewBox="-6 -6 12 12">
          <g className="builder-pins">
            <circle className="builder-you" cx="0" cy="0" r="2.4" />
          </g>
        </svg>
        {t('cards.map.legendYou')}
      </span>
      <span data-kind="start">
        <svg aria-hidden="true" className="key builder-pins" viewBox="-6 -6 12 12">
          {pin(1)}
        </svg>
        {t('cards.map.legendStart')}
      </span>
      <span data-kind="stop">
        <svg aria-hidden="true" className="key builder-pins" viewBox="-6 -6 12 12">
          {pin(2)}
        </svg>
        {t('cards.map.legendStopInOrder')}
      </span>
      <span data-kind="way">
        <svg aria-hidden="true" className="key builder-way" viewBox="-6 -6 12 12">
          {lane(0, false, -5, 5)}
        </svg>
        {t('cards.map.legendWay')}
      </span>
      <span data-kind="again">
        <svg aria-hidden="true" className="key builder-way" viewBox="-6 -6 12 12">
          {lane(-1.8, false, -5, 5)}
          {lane(1.8, true, 5, -5)}
        </svg>
        {t('cards.map.legendAgain')}
      </span>
      <span data-kind="home">
        <svg aria-hidden="true" className="key builder-way" viewBox="-6 -6 12 12">
          <g data-home="true">
            <line x1={-5} x2={5} y1={0} y2={0} />
            <polygon points={arrowAt({ x1: -5, y1: 0, x2: 5, y2: 0 }, 1.8)} />
          </g>
        </svg>
        {t('cards.map.legendHome')}
      </span>
    </>
  );
}

/**
 * Over the rooms: the selected stop's ring, a pin on each stop's top-right
 * corner saying its place (the start's ringed once the loop is closed, a dot
 * left of it per option on), and the character as a dot on its room's
 * bottom-left corner, where no pin goes. The pins take no pointer, so a
 * click on one is a click on its room (`pickRoom`).
 */
export const BuilderPins = memo(function BuilderPins({
  drawing,
  marks,
  you
}: {
  drawing: MapDrawing;
  marks: BuilderMarks;
  you: RoomId | null;
}) {
  const at = useMemo(() => new Map(drawing.nodes.map((node) => [node.id, node])), [drawing]);
  const { corner, pin, you: dot } = BUILDER_MARKS;
  const selected = marks.selected === null ? undefined : at.get(marks.selected);
  const stood = you === null ? undefined : at.get(you);
  // A room a loop passes twice wears the first place it was given.
  const pins = marks.stops.flatMap((id, index) =>
    marks.stops.indexOf(id) === index ? [{ id, place: index + 1 }] : []
  );
  return (
    <g className="builder-pins">
      {selected !== undefined && (
        <rect
          className="builder-selected"
          height={2 * (corner + MARKS.selected.over)}
          rx={1.2}
          strokeWidth={MARKS.selected.stroke}
          width={2 * (corner + MARKS.selected.over)}
          x={selected.x - corner - MARKS.selected.over}
          y={selected.y - corner - MARKS.selected.over}
        />
      )}
      {pins.map(({ id, place }) => {
        const node = at.get(id);
        if (node === undefined) return null;
        const closed = place === 1 && marks.home !== null;
        return (
          <g
            className="builder-pin"
            data-closed={closed ? 'true' : undefined}
            data-first={place === 1 ? 'true' : undefined}
            data-stop={place}
            key={id}
          >
            <circle cx={node.x + corner} cy={node.y - corner} r={pin} />
            <text x={node.x + corner} y={node.y - corner}>
              {place}
            </text>
            {/* The lap ends here: a ring round the start's pin once the loop is closed. */}
            {closed && (
              <circle
                className="builder-pin-ring"
                cx={node.x + corner}
                cy={node.y - corner}
                r={pin + BUILDER_MARKS.ring}
              />
            )}
            {(marks.flagged.get(id) ?? []).map((flag, index) => (
              <circle
                className="builder-pin-flag"
                cx={node.x + corner - pin - BUILDER_MARKS.flag * (2 * index + 1.4)}
                cy={node.y - corner}
                data-flag={flag}
                key={flag}
                r={BUILDER_MARKS.flag}
              />
            ))}
          </g>
        );
      })}
      {stood !== undefined && (
        <circle className="builder-you" cx={stood.x - corner} cy={stood.y + corner} r={dot} />
      )}
    </g>
  );
});
