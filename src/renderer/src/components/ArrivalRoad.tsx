/**
 * The road ahead on the route card (mockup B, the user, 2026-12-22): a bar
 * drawn to time, red where the fighting is, and the stretches of road under
 * it, each with what it is expected to take, as it stands now (`arrivalLeft`,
 * which the card counts down between pushes). See `mudengine-ui` ›
 * parts/cards.md › *The route face counts down to the destination*.
 */
import type { ReactNode } from 'react';

import type { ArrivalLeft, ArrivalStretch, StretchKind } from '@shared/arrival';
import { asRoomReference, type RoomReference } from '@shared/world';
import { span } from '../lib/clock';
import { t } from '../lib/i18n';
import Icon, { type IconName } from './Icon';

export interface ArrivalRoadProps {
  /** The estimate as it stands now (`arrivalLeft`). */
  road: ArrivalLeft;
  /** The command being sent, shown on the stretch being walked; null when none is. */
  command: string | null;
  /** A room's name as the card draws it: a control opening the route panel, or text. */
  place(name: string, room: RoomReference | null): ReactNode;
}

function iconOf(kind: StretchKind): IconName {
  switch (kind) {
    case 'run':
      return 'run';
    case 'fight':
      return 'sword';
    case 'rest':
      return 'bed';
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

/**
 * What a stretch holds, in a line, what matters first, since a narrow card
 * cuts the end off: the rest's health, the monsters and their rounds, then
 * the lairs and the steps.
 */
function metaOf(stretch: ArrivalStretch): string {
  const parts: string[] = [];
  if (stretch.health !== null) {
    parts.push(
      t('cards.navigation.route.restLine', {
        from: Math.round(stretch.health.from * 100),
        to: Math.round(stretch.health.to * 100)
      })
    );
  }
  const monsters = stretch.monsters
    .filter((monster) => monster.count >= 0.5)
    .map((monster) =>
      t('cards.navigation.route.stretchMonster', {
        count: Math.round(monster.count),
        name: monster.name
      })
    );
  if (monsters.length > 0) parts.push(monsters.join(', '));
  if (stretch.rounds >= 0.5) {
    parts.push(t('cards.navigation.route.stretchRounds', { count: Math.round(stretch.rounds) }));
  }
  if (stretch.unweighed >= 0.5) {
    parts.push(
      t('cards.navigation.route.stretchUnweighed', { count: Math.round(stretch.unweighed) })
    );
  }
  if (stretch.lairs > 0) {
    parts.push(
      stretch.lairs === 1
        ? t('cards.navigation.route.stretchLairs.one')
        : t('cards.navigation.route.stretchLairs.many', { count: stretch.lairs })
    );
  }
  if (stretch.steps > 0) {
    parts.push(
      stretch.steps === 1
        ? t('cards.navigation.route.stretchSteps.one')
        : t('cards.navigation.route.stretchSteps.many', { count: stretch.steps })
    );
  }
  return parts.join(' · ');
}

// Not memoised: it moves with the card's one-second clock and its `place`.
export default function ArrivalRoad({ road: left, command, place }: ArrivalRoadProps) {
  return (
    <div className="arrival-road">
      {/* Each segment's width is its time: quiet town steps take less of the bar than a forest of lairs. */}
      <div aria-label={t('cards.navigation.route.roadLabel')} className="arrival-bar" role="img">
        {left.stretches.map((stretch, index) => (
          <span
            className="arrival-segment"
            data-kind={stretch.kind}
            key={`${stretch.room}-${index}`}
            style={{ flexGrow: Math.max(stretch.seconds, 0.001) }}
          />
        ))}
      </div>
      <div className="arrival-ticks">
        <span>{t('cards.navigation.route.nowTick')}</span>
        <span>{t('cards.navigation.route.endTick', { span: span(left.seconds * 1000) })}</span>
      </div>
      <ol
        aria-label={t('cards.navigation.route.stretchesLabel')}
        className="arrival-stretches from-medium"
      >
        {left.stretches.map((stretch, index) => (
          <li
            data-kind={stretch.kind}
            data-now={index === 0 ? '' : undefined}
            key={`${stretch.room}-${index}`}
          >
            <span className="arrival-icon">
              <Icon name={iconOf(stretch.kind)} />
            </span>
            <span className="arrival-what">
              <span className="arrival-name">
                {place(stretch.name, asRoomReference(stretch.room))}
              </span>
              <span className="arrival-meta">
                {index === 0 && command !== null && <kbd className="step-command">{command}</kbd>}
                {metaOf(stretch)}
              </span>
            </span>
            <span className="arrival-time">{span(stretch.seconds * 1000)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
