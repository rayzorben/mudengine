/**
 * The rooms a character last walked through, oldest first, for its footsteps
 * on the map and the way it is facing (user, 2026-12-06): each room it leaves
 * is added as it changes, up to `kept`. Read off the room as the card sees it
 * change, so it starts empty when the window opens. The list keeps its
 * identity until the character moves.
 */
import { useState } from 'react';

import type { RoomId } from '@shared/world';

export function useFootsteps(here: RoomId | null, kept: number): readonly RoomId[] {
  const [walked, setWalked] = useState<{ at: RoomId | null; steps: readonly RoomId[] }>({
    at: here,
    steps: []
  });
  if (walked.at !== here) {
    setWalked({
      at: here,
      // A room left for nowhere known is not a step: an unknown room breaks the trail.
      steps: walked.at === null || here === null ? [] : [...walked.steps, walked.at].slice(-kept)
    });
  }
  return walked.steps;
}
