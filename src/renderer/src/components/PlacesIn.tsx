import { Fragment, useState } from 'react';

import { t } from '../lib/i18n';
import { roomId, type MobSpawn, type PlaceGroup } from '@shared/world';

/**
 * Where the realm puts a monster or an item, as places you can plan a walk to.
 *
 * The answer to *where do I find one of these*, which until now the client
 * held and could not draw: `Rooms.NPC` and `Rooms.Lair` were read forwards
 * only, so the Room card could say what a lair holds and nothing could say
 * where a monster is (`WorldGraph.mobPlaces`); `Rooms.Placed` likewise for an
 * item (`WorldGraph.itemPlaces`).
 *
 * **A group of one room is a place; a group of several is a choice.** One room
 * is a button that opens the route panel on it, exactly as a shop's name in
 * `Sold by` is. Several rooms of one name open *in place* into their addresses,
 * each its own button — never a button that walks to the first of them, which
 * is the guess this project refuses everywhere a walk is at the end of it. It
 * discloses rather than opening a second panel, because the panel a room opens
 * is the one this row is a way into.
 */
export default function PlacesIn({
  spawns,
  more,
  choose,
  onRoom,
  onResize
}: {
  spawns: ReadonlyArray<PlaceGroup & Partial<Pick<MobSpawn, 'via' | 'max'>>>;
  more: number;
  /** The title on a group of several: what opening it shows. */
  choose: (room: string) => string;
  onRoom: ((map: number, room: number) => void) | null;
  onResize: (() => void) | null;
}) {
  /*
   * Which group is open, by its own identity rather than its index: the answer
   * is re-fetched as the query narrows, and an index would keep a *different*
   * group open under the pointer.
   */
  const [open, setOpen] = useState<string | null>(null);
  return (
    <dd>
      {spawns.map((spawn, index) => {
        const key = `${spawn.via ?? ''}:${spawn.roomName}`;
        const only = spawn.count === 1 ? spawn.rooms[0] : undefined;
        const showing = open === key;
        return (
          <Fragment key={key}>
            {index > 0 && ', '}
            {onRoom === null ? (
              spawn.roomName
            ) : only !== undefined ? (
              <button
                className="lookup"
                onClick={() => onRoom(only.map, only.room)}
                title={t('cards.reference.item.shopRouteTitle', { room: spawn.roomName })}
                type="button"
              >
                {spawn.roomName}
              </button>
            ) : (
              <button
                aria-expanded={showing}
                className="lookup"
                onClick={() => {
                  setOpen(showing ? null : key);
                  // The panel this may be drawn in is placed against its
                  // measured size, so a disclosure that makes it taller has to
                  // say so or it is left hanging off the bottom of the window.
                  // The Player flyout's faces are the same shape.
                  onResize?.();
                }}
                title={choose(spawn.roomName)}
                type="button"
              >
                {spawn.roomName}
              </button>
            )}
            {spawn.count > 1 && (
              <span className="quiet">
                {' '}
                {t('cards.reference.mob.spawnCount', { count: spawn.count })}
              </span>
            )}
            {/* The lair's slot count, where every room in the group agrees on
                one — see `MobSpawn.max`. Worded *to a room* rather than *at
                once*, because a group is several rooms and the figure is each
                room's: `Snowy Plains ×3 (up to 2 at once)` reads as two across
                the three, which is not what the realm said about any of them. */}
            {spawn.max !== undefined &&
              spawn.max !== null &&
              (spawn.max === 1 ? (
                <span className="quiet"> {t('cards.reference.mob.spawnMax.one')}</span>
              ) : (
                <span className="quiet">
                  {' '}
                  {t('cards.reference.mob.spawnMax.many', { max: spawn.max })}
                </span>
              ))}
            {showing && onRoom !== null && (
              <span className="spawn-rooms">
                {spawn.rooms.map((room) => (
                  <button
                    className="lookup"
                    key={`${room.map}/${room.room}`}
                    onClick={() => onRoom(room.map, room.room)}
                    title={t('cards.reference.item.shopRouteTitle', { room: spawn.roomName })}
                    type="button"
                  >
                    {roomId(room.map, room.room)}
                  </button>
                ))}
                {/* The group is capped, so a group with more rooms than it
                    lists says so rather than reading as the whole set. */}
                {spawn.rooms.length < spawn.count && (
                  <span className="quiet">
                    {t('cards.reference.mob.spawnRoomsMore', {
                      count: spawn.count - spawn.rooms.length
                    })}
                  </span>
                )}
              </span>
            )}
          </Fragment>
        );
      })}
      {/* And so does the list of groups. A truncated answer that reads as a
          whole one is the lie a cap is otherwise free to tell. */}
      {more > 0 && (
        <span className="quiet">{t('cards.reference.mob.spawnMore', { count: more })}</span>
      )}
    </dd>
  );
}
