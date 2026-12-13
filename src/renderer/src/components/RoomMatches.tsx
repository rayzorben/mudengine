/**
 * The rooms a room search found, as the list under its field: the rooms walked
 * to before under *Recent*, saying when, then the realm's other rooms, each
 * group best match first and each row ending in how many steps away it is
 * (user, 2026-10-10, 2026-12-06 and 2026-12-11). Main orders them so (`Invoke.searchRooms`);
 * the route panel, the Map card's fields and the loop builder all draw this.
 * MegaMUD's name for a room goes before the realm's (`lib/nicknames.ts`).
 */
import type { ReactNode } from 'react';

import StepsAway from './StepsAway';
import type { ListNavigation } from '../hooks/useListNavigation';
import { useAgoNow } from '../hooks/useNow';
import { t } from '../lib/i18n';
import { foundRoomHint } from '../lib/visited';
import { nicknamedLabel, withMarks } from '../lib/nicknames';
import { wasVisited, type FoundRoom } from '@shared/destinations';

export interface RoomMatchesProps {
  className: string;
  matches: FoundRoom[];
  list: ListNavigation<FoundRoom>;
  onChoose(room: FoundRoom): void;
  /** Drawn as the one row when nothing matched. */
  empty?: ReactNode;
}

export default function RoomMatches({
  className,
  matches,
  list,
  onChoose,
  empty
}: RoomMatchesProps) {
  const now = useAgoNow();
  const recent = matches.some(wasVisited);
  /* A heading opens each group, once any room listed was walked to before. */
  const heading = (room: FoundRoom, index: number): ReactNode => {
    const opens = index === 0 || (!wasVisited(room) && wasVisited(matches[index - 1]!));
    if (!recent || !opens) return null;
    return groupLabel(wasVisited(room) ? 'recent' : 'others');
  };
  return (
    <ul className={className} ref={list.listRef}>
      {matches.length === 0
        ? empty
        : matches.flatMap((room, index) => [
            heading(room, index),
            <li
              data-active={list.isActive(index) ? 'true' : 'false'}
              data-visited={wasVisited(room) ? 'true' : undefined}
              key={`${room.map}/${room.room}`}
              {...list.hover(index)}
            >
              <button
                onClick={() => onChoose(room)}
                // The list is driven from the field, which keeps the caret:
                // clicking a room must not move focus out of it.
                onMouseDown={(event) => event.preventDefault()}
                type="button"
              >
                <span>{nicknamedLabel(room)}</span>
                <span className="hint">{withMarks(foundRoomHint(room, now), room.nickname)}</span>
                <StepsAway steps={room.steps} />
              </button>
            </li>
          ])}
    </ul>
  );
}

function groupLabel(group: 'recent' | 'others'): ReactNode {
  return (
    <li
      className="room-matches-group"
      data-group={group}
      key={`group:${group}`}
      role="presentation"
    >
      {group === 'recent' ? t('rooms.groups.recent') : t('rooms.groups.others')}
    </li>
  );
}
