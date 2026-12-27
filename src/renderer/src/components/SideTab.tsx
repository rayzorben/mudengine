/**
 * What a character's tab holds down a side of the window (Ray, 2026-12-27,
 * mockup A): the picture in its cell at the window's edge, and beside it the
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
        {waiting !== null && level !== null ? (
          <span className="level-tag" data-waiting="true">
            {level}
            <Icon name={levelChevron(level, waiting)} />
            {waiting}
          </span>
        ) : (
          level !== null && <span className="level-tag">{level}</span>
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

/** The row beside the picture: who, doing what, and how healthy. */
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
  /** What it is doing, or what is wrong; the room is drawn where there is none. */
  marks: readonly TabMark[];
  room: string | null;
  /** The second line's end: the exp rate, or whom a shared character is reached through. */
  note?: ReactNode;
  hp?: ReactNode;
  keys: ReactNode;
}) {
  const kind = [race, className].filter((word) => word !== null).join(' ');
  return (
    <span className="side-text">
      <span className="side-line">
        <span className="who" title={title}>
          <span className="name">{name}</span>
          {mention}
          {marks.map((mark) => {
            const icon = mark.kind === undefined ? undefined : KIND_ICON[mark.kind];
            return (
              <span
                aria-label={mark.label}
                className="mark"
                data-kind={mark.kind}
                data-level={mark.level}
                key={mark.label}
                title={mark.detail ?? mark.label}
              >
                {icon !== undefined && <Icon name={icon} />}
                <span className="mark-word">{mark.count ?? mark.label}</span>
              </span>
            );
          })}
          {marks.length === 0 && room !== null && (
            <span className="where" title={room}>
              {room}
            </span>
          )}
        </span>
        {keys}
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
        {note}
      </span>
      {hp}
    </span>
  );
}
