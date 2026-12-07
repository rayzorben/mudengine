/**
 * The room the Map card's finder found: its name and number, a press to let
 * it go, and the two ways to ask for a route to it. *Route from my room* is
 * one press; *From another room* opens the only start field there is. Each
 * chip is lit while its route is on the map, and a press on a lit one drops
 * the route and keeps the room. See `mudengine-ui` › `parts/map.md` ›
 * *The route preview*.
 */
import { memo, useCallback, useState } from 'react';

import Icon from './Icon';
import RoomField from './RoomField';
import type { PickedRoom, RoutePreview } from '../hooks/useRoutePreview';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { FoundRoom } from '@shared/destinations';

export interface MapFoundRoomProps extends Pick<
  RoutePreview,
  'routed' | 'from' | 'routeFrom' | 'unroute' | 'clear'
> {
  room: PickedRoom;
  search(query: string): Promise<FoundRoom[]>;
  /** Whether the character's room is known, so a route can start from it. */
  placed: boolean;
  /** Where the caret goes once the start field is picked from, left or closed. */
  onDone?: () => void;
}

function MapFoundRoom({
  room,
  routed,
  from,
  routeFrom,
  unroute,
  clear,
  search,
  placed,
  onDone
}: MapFoundRoomProps) {
  // The start field is out: asked for, and no start picked yet.
  const [choosing, setChoosing] = useState(false);
  // A press that closes the start field hands back the caret the field took.
  const closeStart = (): void => {
    if (!choosing) return;
    setChoosing(false);
    onDone?.();
  };
  // The field hands the caret back itself once a room is picked.
  const pickStart = useCallback(
    (start: PickedRoom): void => {
      setChoosing(false);
      routeFrom(start);
    },
    [routeFrom]
  );
  const fromHere = routed && from === null;
  return (
    <>
      <div className="map-found" data-room={room.id}>
        <div className="map-found-room">
          <Icon name="eye" />
          <span className="map-found-name" title={room.name}>
            {room.name}
          </span>
          <span className="map-found-ref">{room.id}</span>
          <button
            aria-label={t('cards.map.finder.letGo')}
            className="quiet builder-key"
            onClick={() => {
              closeStart();
              clear();
            }}
            onMouseDown={keepFocus}
            title={t('cards.map.finder.letGo')}
            type="button"
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="map-found-routes">
          {placed && (
            <button
              aria-pressed={fromHere}
              className="chip pick"
              data-route="here"
              onClick={() => {
                closeStart();
                if (fromHere) unroute();
                else routeFrom(null);
              }}
              onMouseDown={keepFocus}
              type="button"
            >
              <Icon name="route" />
              {t('cards.map.finder.routeFromHere')}
            </button>
          )}
          <button
            aria-pressed={from !== null || choosing}
            className="chip pick"
            data-route="other"
            onClick={() => {
              if (from !== null) unroute();
              else if (choosing) closeStart();
              else setChoosing(true);
            }}
            onMouseDown={keepFocus}
            title={from === null ? undefined : `${from.name} ${from.id}`}
            type="button"
          >
            {from === null
              ? t('cards.map.finder.routeFromOther')
              : t('cards.map.finder.routeFromRoom', { roomName: from.name })}
          </button>
        </div>
      </div>
      {choosing && (
        <div className="map-finder-fields">
          <RoomField
            autoFocus
            label={t('cards.map.finder.fromAria')}
            onDone={onDone}
            onPick={pickStart}
            placeholder={t('cards.map.finder.fromPlaceholder')}
            search={search}
          />
        </div>
      )}
    </>
  );
}

export default memo(MapFoundRoom);
