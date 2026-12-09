/**
 * What the game map draws besides the rooms, from one character's slices: the
 * lap's stops left, the realm's finds, the found ways, where players were last
 * seen, a lost room's candidates and the round's beat. The game view and the
 * Game Map card both draw `WorldCanvas` from it. See `mudengine-ui` ›
 * `parts/game.md`.
 */
import { useMemo } from 'react';

import { roomsWithFinds } from '@shared/finds';
import { isFoundWay } from '@shared/memory';
import { roomAddress } from '@shared/world';
import { candidatesOf } from '../lib/gameArena';
import { useRoundAnchor } from './useRoundAnchor';
import type { SessionView } from './useSessionViews';

/** The slices of a character's view the map reads, each its own push. */
export type MapSlices = Pick<
  SessionView,
  'character' | 'walk' | 'loop' | 'finds' | 'learned' | 'players'
> & { rounds: SessionView['automation']['rounds'] };

export function useMapScene({ character, walk, loop, finds, learned, players, rounds }: MapSlices) {
  const going = character.combat.engaged || walk.status === 'walking';
  const anchor = useRoundAnchor(rounds, going);
  const stops = useMemo(() => new Set(loop.remainingStops), [loop.remainingStops]);
  const findRooms = useMemo(() => roomsWithFinds(finds), [finds]);
  // The ways, not a shop's stock; each drawn where it is believable (`drawFound`).
  const found = useMemo(
    () =>
      learned
        .filter(isFoundWay)
        .map((one) => ({ from: one.from, to: one.to, command: one.command })),
    [learned]
  );
  const seen = useMemo(
    () =>
      Object.values(players).flatMap((record) =>
        record.lastRoom === null || record.lastRoomAt === null
          ? []
          : [{ name: record.name, room: record.lastRoom, at: record.lastRoomAt }]
      ),
    [players]
  );
  const candidates = useMemo(() => candidatesOf(character), [character]);
  return {
    here: roomAddress(character.room),
    rounds: anchor,
    stops,
    finds: findRooms,
    found,
    players: seen,
    candidates,
    trail: walk.path
  };
}
