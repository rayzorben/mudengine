/**
 * What Tab offers at each character's statline (`lib/lineCompletion.ts`),
 * read from the views at the press. One function for the life of the window,
 * so the consoles, which are memoised, are not drawn again on every push.
 */
import { useCallback, useRef } from 'react';

import { completion, completionWorld, type Completion } from '../lib/lineCompletion';
import type { SessionId } from '@shared/ipc';
import type { CharacterState } from '@shared/character';

export function useLineCompletion(
  views: Readonly<Record<SessionId, { character: CharacterState } | undefined>>
): (session: SessionId, before: string) => Completion | null {
  const latest = useRef(views);
  latest.current = views;
  return useCallback(
    (session, before) => completion(before, completionWorld(latest.current[session]?.character)),
    []
  );
}
