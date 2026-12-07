/**
 * The Map card's finder: one field that finds a room, drawn while the card's
 * search glyph has it out; the room found, with the presses that ask for a
 * route to it (`MapFoundRoom`); and the pager through a route's legs, drawn
 * whenever there is a route. With no room found, the pager goes through the
 * route being walked, from the page the character is on.
 *
 * Finding a room moves the map to it and asks for no start (user,
 * 2026-12-06). A route asked for after is planned and shown one leg at a
 * time, each leg the stretch the map draws whole around its first room
 * (`pagesOf`, in main). The pager names the jump between two legs: the way
 * up, the typed exit, the portal or the step onto another map.
 */
import { memo } from 'react';

import LegPager from './LegPager';
import MapFoundRoom from './MapFoundRoom';
import RoomField from './RoomField';
import type { PickedRoom, RoutePreview } from '../hooks/useRoutePreview';
import type { WalkPager } from '../hooks/useWalkPages';
import { t } from '../lib/i18n';
import type { FoundRoom } from '@shared/destinations';

export interface MapRouteFinderProps {
  preview: RoutePreview;
  /** A room picked in the field: the card moves the map to it and folds the field. */
  onFind(room: PickedRoom): void;
  search(query: string): Promise<FoundRoom[]>;
  /** Whether the character's room is known, so a route can start from it. */
  placed: boolean;
  /** Whether the field is out, from the search glyph in the action column. */
  finding: boolean;
  onDone?: () => void;
  /** The route being walked, paged, drawn when there is no room found. */
  walk: WalkPager;
  /** Where the walk ends, for its last page. */
  walkingTo: string;
  /** A key or a press on the finder: the hand is still on it (`useIdleReset`). */
  onActivity?: () => void;
}

function MapRouteFinder({
  preview,
  onFind,
  search,
  placed,
  finding,
  onDone,
  walk,
  walkingTo,
  onActivity
}: MapRouteFinderProps) {
  const found = preview.to;
  const note = preview.planning ? (
    <div className="map-finder-note quiet">{t('cards.map.preview.planning')}</div>
  ) : preview.refused !== null ? (
    <div className="map-finder-note route-refused">{preview.refused}</div>
  ) : preview.legs.length > 0 ? (
    <LegPager
      at={preview.leg}
      close={preview.unroute}
      destination={found?.name ?? ''}
      first={0}
      legs={preview.legs}
      page={preview.page}
    />
  ) : found === null && walk.walking !== null ? (
    <LegPager
      at={walk.shown ?? walk.walking}
      close={null}
      destination={walkingTo}
      first={walk.walking}
      legs={walk.legs}
      page={walk.page}
    />
  ) : null;
  const fielded = finding && found === null;
  if (!fielded && found === null && note === null) return null;
  return (
    <div className="map-finder" onKeyDownCapture={onActivity} onPointerDownCapture={onActivity}>
      {fielded && (
        <div className="map-finder-fields">
          <RoomField
            autoFocus
            label={t('cards.map.finder.toAria')}
            onDone={onDone}
            onPick={onFind}
            placeholder={t('cards.map.finder.toPlaceholder')}
            search={search}
          />
        </div>
      )}
      {found !== null && (
        <MapFoundRoom
          clear={preview.clear}
          from={preview.from}
          onDone={onDone}
          placed={placed}
          room={found}
          routeFrom={preview.routeFrom}
          routed={preview.routed}
          search={search}
          unroute={preview.unroute}
        />
      )}
      {note}
    </div>
  );
}

export default memo(MapRouteFinder);
