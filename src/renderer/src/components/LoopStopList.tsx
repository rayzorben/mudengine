/*
 * The loop builder's stops, beside its map (Ray, 2026-12-22, mockup A with
 * mockup C's list): each stop numbered as its pin is, and under it the leg it
 * walks to the next one, flagged where it walks back over ground an earlier
 * leg walked. Only the selected stop is open, with its waits and option
 * tiles; the others are one line with an icon per option on. The last row
 * says where the lap goes from the last stop. Hovering a row lights its leg
 * on the map; the stop clicked on the map is selected here. See
 * `mudengine-ui` › `parts/map.md`.
 */
import { useEffect, useRef } from 'react';

import { RoomName } from './EntityName';
import Icon from './Icon';
import { StopFlagBadges, StopFlagChips } from './LoopBuilderParts';
import { CountInput } from './SupplyControls';
import { mayStay, notableSteps, stopParts, type LoopShape } from '../lib/builder';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { LINGER_MAX_SECONDS, type StopOptions, type StopTimings } from '@shared/loops';
import type { Direction, LoopDraftWaypoint, RoomId, RouteStep } from '@shared/world';

/** What a row changes, by room; the card turns each into one edit of its work. */
export interface StopEdits {
  /** Opens a stop's row, or closes the open one (null). */
  select(room: RoomId | null): void;
  light(leg: number | null): void;
  remove(index: number): void;
  linger(room: RoomId, seconds: number): void;
  regen(room: RoomId, seconds: number): void;
  stay(room: RoomId): void;
  options(room: RoomId, next: StopOptions): void;
}

export interface LoopStopListProps {
  /** The stops in order, named as the plan names them. */
  stops: readonly LoopDraftWaypoint[];
  /** The steps of the leg out of each stop; a there-and-back's last stop has none. */
  legs: readonly (readonly RouteStep[])[];
  /** Whether each leg walks back over ground an earlier one walked (`walksBack`). */
  back: readonly boolean[];
  shape: LoopShape;
  /** The leg that walks home to stop 1 (`homeLeg`), or null. */
  home: number | null;
  /** Stop 1's one way out (`onlyWayOut`), or null where it has more or is not drawn. */
  onlyWay: Direction | null;
  selected: RoomId | null;
  timing: Pick<StopTimings, 'lingers' | 'regens' | 'stay' | 'options'>;
  edits: StopEdits;
  goToRoom: ((room: string) => void) | null | undefined;
}

export default function LoopStopList({
  stops,
  legs,
  back,
  shape,
  home,
  onlyWay,
  selected,
  timing,
  edits,
  goToRoom
}: LoopStopListProps) {
  const { lingers, regens, stay, options } = timing;
  const rows = useRef(new Map<RoomId, HTMLLIElement>());
  // The stop clicked on the map, brought into view in the list.
  useEffect(() => {
    if (selected !== null) rows.current.get(selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const rooms = stops.map((stop) => stop.id);
  const first = stops[0];
  const firstBack = shape === 'loop' ? back.indexOf(true) : -1;

  return (
    <>
      <ol className="builder-waypoints">
        {stops.map((stop, index) => {
          const leg = legs[index];
          const open = selected === stop.id;
          return (
            <li
              data-selected={open ? 'true' : undefined}
              key={`${stop.id}-${index}`}
              onMouseEnter={() => edits.light(index)}
              onMouseLeave={() => edits.light(null)}
              ref={(node) => {
                if (node === null) rows.current.delete(stop.id);
                else rows.current.set(stop.id, node);
              }}
            >
              <div className="builder-waypoint" data-kind={index === 0 ? 'start' : 'waypoint'}>
                <button
                  aria-label={t('cards.builder.selectStop', { place: index + 1, room: stop.name })}
                  className="builder-index"
                  onClick={() => edits.select(stop.id)}
                  onMouseDown={keepFocus}
                  type="button"
                >
                  {index + 1}
                </button>
                <RoomName className="step-name" open={goToRoom} room={stop.id}>
                  {stop.name}
                </RoomName>
                {!open && <StopFlagBadges options={options[stop.id]} />}
                <span className="chip off">
                  {stopParts({ room: `${stop.name} ${stop.id}` }).at}
                </span>
                <button
                  aria-expanded={open}
                  aria-label={t('cards.builder.stopOptions', { room: stop.name })}
                  className="quiet builder-expand"
                  onClick={() => edits.select(open ? null : stop.id)}
                  onMouseDown={keepFocus}
                  title={t('cards.builder.stopOptions', { room: stop.name })}
                  type="button"
                >
                  <Icon name={open ? 'chevronUp' : 'chevronDown'} />
                </button>
                <button
                  aria-label={t('cards.builder.removeStop', { room: stop.name })}
                  className="quiet builder-remove"
                  onClick={() => edits.remove(index)}
                  onMouseDown={keepFocus}
                  title={t('cards.builder.removeStop', { room: stop.name })}
                  type="button"
                >
                  <Icon name="close" />
                </button>
              </div>
              {open && (
                <div className="builder-stop-times">
                  <label className="builder-linger" title={t('cards.builder.lingerTitle')}>
                    <span className="quiet">{t('cards.builder.linger')}</span>
                    <CountInput
                      className="number"
                      label={t('cards.builder.lingerAria', { room: stop.name })}
                      onCommit={(seconds) =>
                        edits.linger(stop.id, Math.min(LINGER_MAX_SECONDS, seconds))
                      }
                      value={lingers[stop.id] ?? 0}
                    />
                  </label>
                  <label className="builder-linger" title={t('cards.builder.regenTitle')}>
                    <span className="quiet">{t('cards.builder.regen')}</span>
                    <CountInput
                      className="number"
                      label={t('cards.builder.regenAria', { room: stop.name })}
                      onCommit={(seconds) => edits.regen(stop.id, seconds)}
                      value={regens[stop.id] ?? 0}
                    />
                  </label>
                  {mayStay(regens, stop.id, rooms) && (
                    <button
                      aria-pressed={stay === stop.id}
                      className="chip toggle"
                      data-level="ok"
                      data-on={stay === stop.id ? 'true' : 'false'}
                      onClick={() => edits.stay(stop.id)}
                      onMouseDown={keepFocus}
                      title={t('cards.builder.stayTitle')}
                      type="button"
                    >
                      {t('cards.builder.stay')}
                    </button>
                  )}
                </div>
              )}
              {open && (
                <StopFlagChips
                  onChange={(next) => edits.options(stop.id, next)}
                  options={options[stop.id]}
                  room={stop.name}
                />
              )}
              {leg !== undefined && (
                <LegRow back={back[index] === true} home={home === index} steps={leg} />
              )}
            </li>
          );
        })}
      </ol>
      {first !== undefined && stops.length >= 2 && (
        <div className="builder-closing" data-shape={shape}>
          {shape === 'loop'
            ? t('cards.builder.closingLoop', { room: first.name })
            : t('cards.builder.closingBack')}
        </div>
      )}
      {onlyWay !== null && home !== null ? (
        <div className="builder-banner" data-level="warn">
          {t('cards.builder.oneWayOutBanner', { direction: onlyWay })}
        </div>
      ) : (
        firstBack >= 0 && (
          <div className="builder-banner" data-level="warn">
            {t('cards.builder.walksBackBanner', { place: firstBack + 1 })}
          </div>
        )
      )}
    </>
  );
}

/**
 * The leg out of a stop: how many steps, the directions, what it needs, and
 * whether it walks back; the leg home to stop 1 in the hue its lane has on the map.
 */
function LegRow({
  steps,
  back,
  home
}: {
  steps: readonly RouteStep[];
  back: boolean;
  home: boolean;
}) {
  return (
    <div
      className="builder-leg"
      data-back={back ? 'true' : undefined}
      data-home={home ? 'true' : undefined}
    >
      <span className="quiet">
        {steps.length === 1
          ? t('cards.builder.legSteps.one', { count: steps.length })
          : t('cards.builder.legSteps.many', { count: steps.length })}{' '}
        <span className="step-command">{steps.map((step) => step.command).join(', ')}</span>
      </span>
      {back && <span className="chip warn">{t('cards.builder.walksBackChip')}</span>}
      {notableSteps(steps).map(({ at, step }) => (
        <span className="builder-note" key={at}>
          <span className="quiet">{t('cards.builder.stepAt', { at })}</span>
          <span className="step-command">{step.command}</span>
          {step.requirement && (
            <span
              className={step.requirement.kind === 'trap' ? 'chip bad' : 'chip warn'}
              title={step.obstacle?.detail ?? step.requirement.raw}
            >
              {step.obstacle?.label ?? step.requirement.kind}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}
