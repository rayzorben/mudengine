/**
 * The marks every map draws on its rooms (`RoomMarks`), from the realm's find
 * log and the character's corpses. Each half is held still between equal
 * pushes: the finds by the log's identity, the corpses by their rooms, since
 * every push is parsed afresh and a new array per status line would redraw
 * the whole map.
 */
import { useMemo } from 'react';

import type { RoomMarks } from '../lib/mapView';
import { corpseRooms, type Corpses } from '@shared/corpses';
import { roomsWithFinds, type Find } from '@shared/finds';

export function useRoomMarks(finds: readonly Find[], corpses: Corpses): RoomMarks {
  const found = useMemo(() => [...roomsWithFinds(finds)], [finds]);
  const corpseKey = corpseRooms(corpses).join(' ');
  const dead = useMemo(() => (corpseKey === '' ? [] : corpseKey.split(' ')), [corpseKey]);
  return useMemo(() => ({ finds: found, corpses: dead }), [found, dead]);
}
