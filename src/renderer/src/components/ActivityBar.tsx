import { memo, useMemo } from 'react';

import Icon, { type IconName } from './Icon';
import { useConfig } from '../hooks/useConfig';
import type { SessionView } from '../hooks/useSessionViews';
import { activityOf, type ActivityKind, type ActivityTrack } from '../lib/activity';
import { t } from '../lib/i18n';

/** One glyph a status, beside the word that says the same thing. */
const ICONS: Record<ActivityKind, IconName> = {
  disconnected: 'unplug',
  connecting: 'login',
  error: 'alertOctagon',
  fighting: 'sword',
  partyFighting: 'users',
  resting: 'bed',
  meditating: 'moon',
  recovering: 'heart',
  regen: 'stopwatch',
  unread: 'stopwatch',
  shopping: 'bag',
  offline: 'login',
  blocked: 'door',
  searching: 'search',
  lighting: 'flame',
  regrouping: 'users',
  passage: 'stopwatch',
  roomSpell: 'stopwatch',
  afflicted: 'shield',
  walking: 'route',
  running: 'run',
  lap: 'loop',
  looping: 'loop',
  stopped: 'alertTriangle',
  idle: 'activity'
};

/**
 * The most steps drawn a tick each. A tick and its gap are 4px, so sixty are
 * the 240px the bar form takes (`.activity-track[data-solid]`); a longer walk
 * drawn in ticks would take the trail's room.
 */
const TICKS_MOST = 60;

/** The steps as ticks: walked, where the character is, still to walk, and the next stop taller. */
function Track({ track }: { track: ActivityTrack }) {
  const { done, total, stop } = track;
  if (total > TICKS_MOST) {
    const at = (step: number): string => `${(Math.min(step, total) / total) * 100}%`;
    return (
      <span className="activity-track" data-solid="true">
        <span className="activity-walked" style={{ width: at(done) }} />
        {stop !== null && <span className="activity-stop" style={{ left: at(stop) }} />}
      </span>
    );
  }
  return (
    <span className="activity-track">
      {Array.from({ length: total }, (_, index) => {
        const step = index + 1;
        const progress = step <= done ? 'done' : step === done + 1 ? 'now' : 'left';
        return (
          <i data-progress={progress} data-stop={step === stop ? 'true' : undefined} key={step} />
        );
      })}
    </span>
  );
}

export interface ActivityBarProps {
  /** Whose status this is, named when more than one console is on screen. */
  name: string | null;
  /** The shown character's facts; the bar reads these five and nothing else of the view. */
  view: Pick<SessionView, 'state' | 'character' | 'walk' | 'loop' | 'partyHold'>;
}

/**
 * A row above the console that says what the character is doing (the user,
 * 2026-12-06): one status at a time, with the steps left as ticks. Always its
 * full height, so the console under it is never resized by a status changing.
 * `ui.activityBar` puts it away.
 */
function ActivityBar({ name, view }: ActivityBarProps) {
  const shown = useConfig().config.ui.activityBar;
  const { walk, loop, partyHold: party } = view;
  const { phase } = view.state;
  const { inCombat, vitals } = view.character;
  const { target } = view.character.combat;
  const activity = useMemo(
    () => activityOf({ phase, inCombat, vitals, target, walk, loop, party }),
    [phase, inCombat, vitals, target, walk, loop, party]
  );
  if (!shown) return null;
  const { trail } = activity;
  return (
    <div
      aria-label={t('activityBar.aria')}
      className="activity-bar"
      data-kind={activity.kind}
      data-tone={activity.tone}
      role="status"
    >
      <span className="activity-chip">
        <Icon name={ICONS[activity.kind]} size={13} />
        {activity.label}
      </span>
      <span className="activity-trail">
        {name !== null && <span className="activity-who">{name}</span>}
        {trail.map((crumb, index) => (
          <span
            data-now={index === trail.length - 1 ? 'true' : undefined}
            key={`${index}:${crumb}`}
          >
            {crumb}
          </span>
        ))}
      </span>
      {activity.track !== null && <Track track={activity.track} />}
      {activity.count !== null && <span className="activity-count">{activity.count}</span>}
    </div>
  );
}

export default memo(ActivityBar);
