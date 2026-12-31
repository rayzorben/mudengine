/**
 * The Go page: the walk under way with its Stop, the search field, the rooms
 * it finds (the rooms walked to before, then the realm's), and the
 * neighbourhood the character is in. Single steps are in Watch's typing
 * sheet. A name several rooms share lists every one with its address; none is
 * picked for the player. Walking is `walkTo`, through the one navigation engine.
 */
import { memo, useMemo, useState, type ReactNode } from 'react';

import type { CharacterState } from '@shared/character';
import type { FoundRoom } from '@shared/destinations';
import type { Find } from '@shared/finds';
import type { MapLoader } from '@shared/map';
import { roomAddress, type WorldRoom } from '@shared/world';
import { useFootsteps } from '../../hooks/useFootsteps';
import { useRoomMarks } from '../../hooks/useRoomMarks';
import { useRoomSearch } from '../../hooks/useRoomSearch';
import { t } from '../../lib/i18n';
import type { Walker } from '../../lib/mapPicture';
import { tuning } from '../../lib/tuning';
import MapView from '../MapView';

/** Matches listed at once: a phone reads a screenful, and the field narrows the rest. */
const RESULTS = 12;

export interface PhoneMapProps {
  character: CharacterState;
  /** The realm's find log, for the marks every map draws. */
  finds: readonly Find[];
  load: MapLoader;
  search(query: string): Promise<FoundRoom[]>;
  goTo(room: WorldRoom): void;
  /** Back to Watch once a room is chosen, to see the walk. */
  onChosen(): void;
  /** The walk under way, with its Stop (`PhoneWalkCard`). */
  walk: ReactNode;
}

function PhoneMap({ character, finds, load, search, goTo, onChosen, walk }: PhoneMapProps) {
  const rooms = useRoomMarks(finds, character.corpses);
  const [query, setQuery] = useState('');
  const [zoom, setZoom] = useState(() => tuning().mapRoomPixelsSparse);
  const { matches, failed } = useRoomSearch(search, query, true);
  const here = roomAddress(character.room);
  // The character's name and last rooms; the phone's map always follows it, so there is no way back to press.
  const steps = useFootsteps(here, tuning().mapFootsteps);
  const walker = useMemo<Walker>(
    () => ({ name: character.name, steps, home: null, walked: null }),
    [character.name, steps]
  );
  const empty = useMemo(
    () => (
      <div className="phone-quiet">
        {here === null ? t('phone.map.noLocation') : t('phone.map.noData')}
      </div>
    ),
    [here]
  );
  return (
    <div className="phone-map">
      {walk}
      <input
        aria-label={t('phone.map.goAria')}
        className="phone-glass phone-find"
        enterKeyHint="go"
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('phone.map.goTo')}
        type="search"
        value={query}
      />
      {failed !== null && <p className="phone-quiet">{failed}</p>}
      <ul className="phone-found">
        {matches.slice(0, RESULTS).map((found) => (
          <li className="phone-glass phone-row" key={`${found.map}/${found.room}`}>
            <div>
              <b>{found.name}</b>
              <small>{`${found.map}/${found.room}`}</small>
            </div>
            <button
              onClick={() => {
                goTo(found);
                onChosen();
              }}
              type="button"
            >
              {t('phone.map.go')}
            </button>
          </li>
        ))}
      </ul>
      <div className="phone-map-view">
        <MapView
          centre={here}
          empty={empty}
          load={load}
          name="phone"
          onZoom={setZoom}
          rooms={rooms}
          walker={walker}
          zoom={zoom}
        />
      </div>
    </div>
  );
}

export default memo(PhoneMap);
