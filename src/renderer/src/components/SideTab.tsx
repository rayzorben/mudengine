/**
 * What a character's tab holds down a side of the window (Ray, 2026-12-29,
 * mockup C): the picture in its cell at the window's edge, and beside it the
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

const KIND_ICON: Partial<Record<NonNullable<TabMark['kind']>, IconName>> = {
  fighting: 'sword',
  partyFighting: 'sword',
  resting: 'bed',
  meditating: 'sparkle',
  walking: 'footsteps',
  running: 'run',
  looping: 'loop'
};

/**
 * The picture's cell. What lies over the picture, and the exp line under it,
 * are drawn only while the rail is closed to it, since the row beside it says
 * the same when open.
 */
export function SideTabFace({
  character: { name, level, waiting },
  exp,
  children
}: {
  character: SideTabCharacter;
  /**
   * The exp pill. A dash without one: a shared character nobody has opened, or
   * one in a window of its own, whose state is sent to that window alone.
   */
  exp?: ReactNode;
  /** The picture. */
  children: ReactNode;
}) {
  return (
    <span className="tab-face">
      {children}
      <span aria-hidden="true" className="column-only">
        {level !== null && (
          <span className="level-tag">
            <span className="level-now">{level}</span>
            {waiting !== null && (
              <span className="level-next">
                <Icon name={levelChevron(level, waiting)} />
                {waiting}
              </span>
            )}
          </span>
        )}
        <span className="column-name">{name}</span>
        {exp ?? (
          <span className="exp-pill" data-known="false">
            —
          </span>
        )}
      </span>
    </span>
  );
}

/** A mark with its picture. */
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
      <span className="mark-word">{mark.label}</span>
    </span>
  );
}

/**
 * The row beside the picture, two lines (Ray, 2026-12-27, thin mockup B): who,
 * doing what, and its exp rate; then level, race, class and health.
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
  /** What it is doing or what is wrong; the room is drawn where that is nothing. */
  marks: readonly TabMark[];
  room: string | null;
  /** The first line's end: the exp rate, or whom a shared character is reached through. */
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
          {marks.map((mark) => (
            <SideMark key={mark.label} mark={mark} />
          ))}
          {marks.length === 0 && room !== null && (
            <span className="where" title={room}>
              {room}
            </span>
          )}
        </span>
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
