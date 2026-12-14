/**
 * One lookup chosen in the palette: the realm's answer about a name, in the
 * row `usePaletteLookups` keeps. The panel is `ReferencePopover`; this binds
 * it to its place in the row.
 */
import { useCallback } from 'react';

import type { Inspect } from './EntityName';
import ReferencePopover, { type Asked, type ReferencePopoverProps } from './ReferencePopover';
import type { PaletteLookups } from '../hooks/usePaletteLookups';
import { askLine } from '@shared/asking';

export interface PaletteLookupProps extends Pick<
  ReferencePopoverProps,
  'lookup' | 'level' | 'realm' | 'supplies' | 'rules' | 'alertRules' | 'onAcquire'
> {
  id: number;
  asked: Asked;
  row: Pick<PaletteLookups, 'lookUpIn' | 'dismissLookup'>;
  /** Sends a line to the game, or null while the character is not in it. */
  ask: ((command: string) => void) | null;
  chooseOnMap(map: number, room: number): void;
}

export default function PaletteLookup({
  id,
  asked,
  row,
  ask,
  chooseOnMap,
  ...detail
}: PaletteLookupProps) {
  const { lookUpIn, dismissLookup } = row;
  const onDismiss = useCallback(() => dismissLookup(id), [dismissLookup, id]);
  // A name clicked in the panel takes the panel's place, so the row keeps its order.
  const onName = useCallback<Inspect>(
    (name, _anchor, table) => lookUpIn(id, name, table),
    [lookUpIn, id]
  );
  // A shop's room opens the route panel, and this lookup goes as a clicked name's does.
  const onRoom = useCallback(
    (map: number, room: number) => {
      dismissLookup(id);
      chooseOnMap(map, room);
    },
    [dismissLookup, id, chooseOnMap]
  );

  return (
    <ReferencePopover
      {...detail}
      asked={asked}
      inRow
      // By the name looked up, which `ask` matches whole.
      onAsk={ask === null ? null : (word) => ask(askLine(asked.name, word))}
      onDismiss={onDismiss}
      onName={onName}
      onRoom={onRoom}
    />
  );
}
