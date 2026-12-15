/**
 * The Watch page's story for one character, gathered from `session:block`
 * while the phone shell is up, whichever page shows. It starts when the shell
 * does: the blocks before it were classified in main and are not sent again.
 */
import { useCallback, useEffect, useState } from 'react';

import type { Block } from '@shared/blocks';
import type { IpcApi, SessionId } from '@shared/ipc';
import { storyOf, told, type StoryEntry } from '../lib/phoneStory';
import { tuning } from '../lib/tuning';
import { useEveryBlock } from './useEveryBlock';

export function usePhoneStory(
  api: Pick<IpcApi, 'onBlock' | 'everyBlock'>,
  session: SessionId
): StoryEntry[] {
  const [story, setStory] = useState<StoryEntry[]>([]);
  useEffect(() => setStory([]), [session]);
  const read = useCallback((block: Block) => {
    const entry = storyOf(block);
    if (entry !== null) setStory((was) => told(was, entry, tuning().phoneStoryLimit));
  }, []);
  useEveryBlock(api, session, read);
  return story;
}
