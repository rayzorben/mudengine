/**
 * The Watch page's story for one character, gathered from `session:block`
 * while the phone shell is up, whichever page shows. It starts when the shell
 * does: the blocks before it were classified in main and are not sent again.
 */
import { useEffect, useState } from 'react';

import type { IpcApi, SessionId } from '@shared/ipc';
import { storyOf, told, type StoryEntry } from '../lib/phoneStory';
import { tuning } from '../lib/tuning';

export function usePhoneStory(api: Pick<IpcApi, 'onBlock'>, session: SessionId): StoryEntry[] {
  const [story, setStory] = useState<StoryEntry[]>([]);
  useEffect(() => {
    setStory([]);
    return api.onBlock(({ session: from, payload }) => {
      if (from !== session) return;
      const entry = storyOf(payload);
      if (entry !== null) setStory((was) => told(was, entry, tuning().phoneStoryLimit));
    });
  }, [api, session]);
  return story;
}
