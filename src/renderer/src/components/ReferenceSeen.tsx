/**
 * An item's Seen face: the rooms of this realm it was seen in and the players
 * seen wearing it, one list at a time behind a tile each (Ray, 2027-01-01,
 * mockup A). A room opens the route panel and a player the player card. See
 * `mudengine-ui` › `parts/cards.md`.
 */
import { useState, type ReactNode } from 'react';

import Icon, { type IconName } from './Icon';
import PlayerLevel from './PlayerLevel';
import { useAgoNow } from '../hooks/useNow';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { placesSeen, roomsSeen, type PlaceSeen, type RoomSeen } from '../lib/itemSightings';
import { ago, PlayerName } from '../lib/players';
import type { PopoverAnchor } from '../lib/popover';
import { tuning } from '../lib/tuning';
import type { ItemSeen, ItemWorn } from '@shared/itemSeen';
import { asRoomReference } from '@shared/world';

type OpenRoom = ((map: number, room: number) => void) | null;
type OpenPlayer = ((name: string, anchor: PopoverAnchor) => void) | null;
type SeenTab = 'rooms' | 'players';

const WHERE_GLYPH: Readonly<Record<ItemSeen['where'], IconName>> = {
  floor: 'footsteps',
  shop: 'coins',
  search: 'search'
};

function where(seen: ItemSeen): string {
  switch (seen.where) {
    case 'floor':
      return t('cards.reference.item.seen.floor');
    case 'shop':
      return seen.quantity === null
        ? t('cards.reference.item.seen.shop', { price: seen.price })
        : t('cards.reference.item.seen.shopLeft', { price: seen.price, count: seen.quantity });
    case 'search':
      return seen.seen === 1
        ? t('cards.reference.item.seen.search.one')
        : t('cards.reference.item.seen.search.many', { count: seen.seen });
    default: {
      const never: never = seen;
      return never;
    }
  }
}

/** Everything seen in one room with its age, for the title of a row that has no space for it. */
function roomTitle(room: RoomSeen, now: number): string {
  return room.sightings
    .flatMap((seen) => [
      `${where(seen)} · ${ago(seen.at, now)}`,
      ...(seen.where === 'floor'
        ? [t('cards.reference.item.seen.firstTitle', { ago: ago(seen.first, now) })]
        : [])
    ])
    .join('\n');
}

/** A room as the way to it: its name, or its number where others share the name. */
function RoomWay({ room, name, onRoom }: { room: RoomSeen; name: string; onRoom: OpenRoom }) {
  const at = asRoomReference(room.room);
  if (at === null || onRoom === null) return <span>{name}</span>;
  return (
    <button
      className="lookup"
      onClick={() => onRoom(at.map, at.room)}
      onMouseDown={keepFocus}
      title={t('cards.reference.item.shopRouteTitle', { room: name })}
      type="button"
    >
      {name}
    </button>
  );
}

function PlaceRow({ place, now, onRoom }: { place: PlaceSeen; now: number; onRoom: OpenRoom }) {
  const [only, ...others] = place.rooms;
  const { newest } = place;
  return (
    <li className="item-seen-row">
      <span className="item-seen-glyph" data-where={newest.where}>
        <Icon name={WHERE_GLYPH[newest.where]} />
      </span>
      <span className="item-seen-name">
        {only !== undefined && others.length === 0 ? (
          <RoomWay name={place.name} onRoom={onRoom} room={only} />
        ) : (
          <>
            <span>{place.name}</span>
            <span className="item-seen-rooms">
              {t('cards.reference.item.seen.sameName', { count: place.rooms.length })}
            </span>
          </>
        )}
      </span>
      <time>{ago(newest.at, now)}</time>
      {only !== undefined && others.length === 0 ? (
        <span className="item-seen-sub" title={roomTitle(only, now)}>
          {only.sightings.map(where).join(', ')}
        </span>
      ) : (
        <span className="item-seen-sub" data-rooms="">
          {place.rooms.map((room) => (
            <span key={room.room} title={roomTitle(room, now)}>
              <RoomWay name={room.room} onRoom={onRoom} room={room} />
            </span>
          ))}
        </span>
      )}
    </li>
  );
}

function WearerRow({
  worn,
  now,
  level,
  onPlayer
}: {
  worn: ItemWorn;
  now: number;
  level: number | null;
  onPlayer: OpenPlayer;
}) {
  const when = ago(worn.at, now);
  return (
    <li className="item-seen-row">
      <PlayerLevel level={worn.level} online={worn.online} own={level} />
      <span className="item-seen-name">
        {onPlayer === null ? (
          <span>{worn.name}</span>
        ) : (
          <PlayerName className="item-seen-player" name={worn.name} onSelect={onPlayer} />
        )}
        {worn.className !== null && <span>{worn.className}</span>}
      </span>
      <time title={t('cards.reference.item.seen.lookedTitle', { ago: when })}>{when}</time>
      {worn.gang !== null && <span className="item-seen-sub">{worn.gang}</span>}
    </li>
  );
}

/** One of the two tiles: how many, the newest, and the switch to its list. */
function Tile({
  tab,
  icon,
  count,
  word,
  hint,
  newest,
  selected,
  onSelect
}: {
  tab: SeenTab;
  icon: IconName;
  count: number;
  word: string;
  hint: string;
  /** How long ago the newest was, or null where there is none. */
  newest: string | null;
  selected: boolean;
  onSelect(tab: SeenTab): void;
}) {
  return (
    <button
      aria-selected={selected}
      className="item-seen-tile"
      data-tab={tab}
      disabled={count === 0}
      onClick={() => onSelect(tab)}
      onMouseDown={keepFocus}
      role="tab"
      title={hint}
      type="button"
    >
      <span>
        <Icon name={icon} />
        <b>{count}</b> {word}
      </span>
      <span>
        {newest === null
          ? t('cards.reference.item.seen.none')
          : t('cards.reference.item.seen.newest', { ago: newest })}
      </span>
    </button>
  );
}

export default function SeenFace({
  seen,
  worn,
  level,
  onRoom,
  onPlayer,
  onResize
}: {
  seen: readonly ItemSeen[];
  worn: readonly ItemWorn[];
  /** This character's own level, which a wearer's is tinted against. */
  level: number | null;
  onRoom: OpenRoom;
  onPlayer: OpenPlayer;
  onResize: (() => void) | null;
}) {
  const [picked, setPicked] = useState<SeenTab | null>(null);
  const [all, setAll] = useState(false);
  const [onlineOnly, setOnlineOnly] = useState(false);
  const now = useAgoNow();
  const cap = tuning().itemSeenRows;
  const tab = picked ?? (seen.length > 0 ? 'rooms' : 'players');
  const rooms = roomsSeen(seen);
  const online = worn.filter((each) => each.online);
  // Offered where it shortens the list, and there is somebody left on it.
  const offersOnline = worn.length > cap && online.length > 0 && online.length < worn.length;
  const wearers = onlineOnly && offersOnline ? online : worn;

  // The slide-out is placed against its measured size, and each of these changes it.
  const resized = (change: () => void): void => {
    change();
    onResize?.();
  };
  const choose = (next: SeenTab): void =>
    resized(() => {
      setPicked(next);
      setAll(false);
    });

  const rows: ReactNode[] =
    tab === 'rooms'
      ? placesSeen(seen).map((place) => (
          <PlaceRow key={place.name} now={now} onRoom={onRoom} place={place} />
        ))
      : wearers.map((each) => (
          <WearerRow key={each.name} level={level} now={now} onPlayer={onPlayer} worn={each} />
        ));

  return (
    <div className="item-seen" data-face="seen">
      <div className="item-seen-tiles" role="tablist">
        <Tile
          count={rooms}
          hint={t('cards.reference.item.seen.rooms.hint')}
          icon="door"
          newest={seen[0] === undefined ? null : ago(seen[0].at, now)}
          onSelect={choose}
          selected={tab === 'rooms'}
          tab="rooms"
          word={
            rooms === 1
              ? t('cards.reference.item.seen.rooms.one')
              : t('cards.reference.item.seen.rooms.many')
          }
        />
        <Tile
          count={worn.length}
          hint={t('cards.reference.item.seen.players.hint')}
          icon="users"
          newest={worn[0] === undefined ? null : ago(worn[0].at, now)}
          onSelect={choose}
          selected={tab === 'players'}
          tab="players"
          word={
            worn.length === 1
              ? t('cards.reference.item.seen.players.one')
              : t('cards.reference.item.seen.players.many')
          }
        />
      </div>
      {tab === 'players' && offersOnline && (
        <button
          aria-pressed={onlineOnly}
          className="chip pick"
          onClick={() => resized(() => setOnlineOnly(!onlineOnly))}
          onMouseDown={keepFocus}
          title={t('cards.reference.item.seen.onlineHint')}
          type="button"
        >
          {t('cards.reference.item.seen.online', { count: online.length })}
        </button>
      )}
      <ul className="item-seen-list">{all ? rows : rows.slice(0, cap)}</ul>
      {rows.length > cap && (
        <button
          aria-expanded={all}
          className="item-seen-more"
          onClick={() => resized(() => setAll(!all))}
          onMouseDown={keepFocus}
          type="button"
        >
          {all
            ? t('cards.reference.item.seen.showFewer')
            : tab === 'rooms'
              ? t('cards.reference.item.seen.showAllRooms', { count: rooms })
              : t('cards.reference.item.seen.showAllPlayers', { count: wearers.length })}
        </button>
      )}
    </div>
  );
}
