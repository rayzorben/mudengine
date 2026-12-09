/**
 * The monster picked on the game map's arena, for the game view and the Game
 * Map card: a first press picks it, a second, or any press in a fight,
 * attacks it. A target picked in another room is no target here.
 */
import { useCallback, useEffect, useState } from 'react';

import type { CharacterState } from '@shared/character';
import { roomAddress } from '@shared/world';

export function useArenaTarget(character: CharacterState, send: (line: string) => void) {
  const [picked, setPicked] = useState<string | null>(null);
  const here = roomAddress(character.room);
  useEffect(() => setPicked(null), [here]);
  const engaged = character.combat.engaged;
  const onFoe = useCallback(
    (name: string) => {
      if (picked === name || engaged) send(`a ${name}`);
      else setPicked(name);
    },
    [picked, engaged, send]
  );
  return { picked, setPicked, onFoe };
}
