/**
 * What a character's tab holds down a side of the window (Ray, 2026-12-27,
 * thin mockup B): the picture in its cell at the window's edge, and beside it the
 * name, level, race, class and health. The hidden rail is the same tab clipped
 * to the cell, so nothing moves as it opens (`mudengine-ui` › `parts/cards.md`
 * › *The character tabs down a side*).
 */
import type { ReactNode } from 'react';

import Icon, { type IconName } from './Icon';
import LevelWaitingBadge, { levelChevron } from './LevelWaitingBadge';
import { t } from '../lib/i18n';
import type { SideTabCharacter } from '../lib/sideCharacter';
import type { TabMark } from '../lib/tabMark';
import type { Unseen } from '../lib/unseen';

const KIND_ICON: Partial<Record<NonNullable<TabMark['kind']>, IconName>> = {
  alert: 'bell',
  fighting: 'sword',
  partyFighting: 'sword',
  resting: 'bed',
  meditating: 'sparkle',
  walking: 'footsteps',
  running: 'run',
  looping: 'loop'
};

/**
 * The picture's cell. What lies over the picture is drawn only while the rail
 * is closed to it, since the row beside it says the same in words when open.
 */
export function SideTabFace({
  character: { name, level, waiting },
  alerts,
  pace,
  children
}: {
  character: SideTabCharacter;
  /** Alerts nobody has looked at. */
  alerts?: Pick<Unseen, 'critical' | 'warning'>;
  /** The exp pill, only while it reports trouble. */
  pace?: ReactNode;
  /** The picture. */
  children: ReactNode;
}) {
  return (
    <span className="tab-face">
      {children}
      <span aria-hidden="true" className="column-only">
        {level !== null && (
          <span className="level-tag">
            {level}
            {waiting !== null && (
              <span className="level-next">
                <Icon name={levelChevron(level, waiting)} />
                {waiting}
              </span>
            )}
          </span>
        )}
        {alerts !== undefined && alerts.critical + alerts.warning > 0 && (
          <span className="alert-count" data-level={alerts.critical > 0 ? 'critical' : 'warn'}>
            {alerts.critical + alerts.warning}
          </span>
        )}
        {pace}
        <span className="column-name">{name}</span>
      </span>
    </span>
  );
}

/** A mark with its picture; an alert's is the bell and how many. */
function SideMark({ mark }: { mark: TabMark }) {
  const icon = mark.kind === undefined ? undefined : KIND_ICON[mark.kind];
  return (
    <span
      aria-label={mark.label}
      className="mark"
      data-kind={mark.kind}
      data-level={mark.level}
      title={mark.detail ?? mark.label}
    >
      {icon !== undefined && <Icon name={icon} />}
      <span className="mark-word">{mark.count ?? mark.label}</span>
    </span>
  );
}

/**
 * The row beside the picture, two lines (Ray, 2026-12-27, thin mockup B): who,
 * doing what, its alerts and exp rate; then level, race, class and health.
 */
export function SideTabText({
  character: { name, level, waiting, race, className },
  title,
  mention,
  marks,
  room,
  note,
  hp,
  keys
}: {
  character: SideTabCharacter;
  /** The name's tooltip. */
  title?: string;
  mention?: ReactNode;
  /** Its alerts, and what it is doing or what is wrong; the room is drawn where that is nothing. */
  marks: readonly TabMark[];
  room: string | null;
  /** The first line's end: the exp rate, or whom a shared character is reached through. */
  note?: ReactNode;
  hp?: ReactNode;
  keys: ReactNode;
}) {
  const kind = [race, className].filter((word) => word !== null).join(' ');
  const alerts = marks.filter((mark) => mark.kind === 'alert');
  const doing = marks.filter((mark) => mark.kind !== 'alert');
  return (
    <span className="side-text">
      <span className="side-line">
        <span className="who" title={title}>
          <span className="name">{name}</span>
          {mention}
          {doing.map((mark) => (
            <SideMark key={mark.label} mark={mark} />
          ))}
          {doing.length === 0 && room !== null && (
            <span className="where" title={room}>
              {room}
            </span>
          )}
        </span>
        {alerts.map((mark) => (
          <SideMark key={mark.label} mark={mark} />
        ))}
        {keys}
        {note}
      </span>
      <span className="side-line">
        <span className="side-level">
          <span className="level-word">{t('tabs.tab.level')} </span>
          {level ?? '—'}
        </span>
        <LevelWaitingBadge level={level} name={name} waiting={waiting} />
        <span className="side-kind" title={kind}>
          {kind}
        </span>
        {hp}
      </span>
    </span>
  );
}
