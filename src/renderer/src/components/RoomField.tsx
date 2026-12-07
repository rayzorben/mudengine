/**
 * A field that finds a room by name, by `map/room`, or by a name on a map
 * (`12 alley`), and hands on the one picked. Typing searches the realm's
 * index (`useRoomSearch`); the matches open over whatever is under the
 * field, so the card below does not move. Focused and empty, it lists the
 * latest rooms walked to. A chip in the field says how a line with a number
 * in it was read (`readRoomQuery`). The Map card's finder has one for the
 * room to find and one, on request, for a route's start.
 */
import { memo, useState } from 'react';

import ClearField from './ClearField';
import RoomMatches from './RoomMatches';
import { useListNavigation } from '../hooks/useListNavigation';
import { useRoomSearch } from '../hooks/useRoomSearch';
import type { PickedRoom } from '../hooks/useRoutePreview';
import { t } from '../lib/i18n';
import type { FoundRoom } from '@shared/destinations';
import { readRoomQuery, type RoomQuery } from '@shared/roomQuery';
import { roomId } from '@shared/world';

export interface RoomFieldProps {
  label: string;
  placeholder: string;
  onPick(room: PickedRoom): void;
  search(query: string): Promise<FoundRoom[]>;
  /** Where the caret goes once a room is picked or the field is left. */
  onDone?: () => void;
  /** Take the caret when drawn, for a field opened by a press elsewhere. */
  autoFocus?: boolean;
}

/** How the line was read, said only where the matches bear it out. */
function readingOf(read: RoomQuery, matches: readonly FoundRoom[]): string | null {
  const first = matches[0];
  if (first === undefined) return null;
  switch (read.kind) {
    case 'room':
      return t('cards.map.finder.readsRoom', { roomRef: roomId(read.at.map, read.at.room) });
    case 'onMap':
      // The first row is off that map when no room on it matched: the line was only a name.
      return first.map === read.map ? t('cards.map.finder.readsOnMap', { map: read.map }) : null;
    case 'name':
      return null;
    default: {
      const never: never = read;
      return never;
    }
  }
}

function RoomField({ label, placeholder, onPick, search, onDone, autoFocus }: RoomFieldProps) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const { matches, failed, answers } = useRoomSearch(search, query, focused);
  const choose = (room: FoundRoom): void => {
    onPick({ id: roomId(room.map, room.room), name: room.name });
    setQuery('');
    onDone?.();
  };
  const list = useListNavigation<FoundRoom>({
    items: matches,
    onChoose: choose,
    onCancel: () => {
      setQuery('');
      onDone?.();
    }
  });
  const read = readRoomQuery(query);
  // The list on screen answers what is typed: until then it says nothing about the line.
  const settled = answers === query;
  const reading = settled ? readingOf(read, matches) : null;
  const missed = settled && query.trim() !== '' && matches.length === 0 && failed === null;

  return (
    <div className="room-field">
      <ClearField label={label} onClear={() => setQuery('')} query={query}>
        <input
          aria-label={label}
          autoFocus={autoFocus}
          onChange={(event) => setQuery(event.target.value)}
          onBlur={() => setFocused(false)}
          onFocus={() => setFocused(true)}
          onKeyDown={list.onKeyDown}
          placeholder={placeholder}
          spellCheck={false}
          title={failed ?? undefined}
          value={query}
        />
        {reading !== null && <span className="chip info room-field-reads">{reading}</span>}
      </ClearField>
      {(matches.length > 0 || missed) && (
        <RoomMatches
          className="surface route-matches room-field-matches"
          empty={
            <li className="empty">
              {read.kind === 'room'
                ? t('cards.route.noRoomByReference', {
                    roomRef: roomId(read.at.map, read.at.room)
                  })
                : t('cards.route.noRoomByName')}
            </li>
          }
          list={list}
          matches={matches}
          onChoose={choose}
        />
      )}
    </div>
  );
}

export default memo(RoomField);
