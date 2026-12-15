/**
 * Every block of one character, for a view that draws them all (the game
 * view's blows, the phone's story), while that view is up. It starts when the
 * view does: the blocks before it were classified in main and are not sent
 * again. `read` is kept by its caller (`useCallback`), or the feed is taken up
 * again on every render.
 */
import { useEffect } from 'react';

import type { Block } from '@shared/blocks';
import type { IpcApi, SessionId } from '@shared/ipc';
import { readEveryBlock } from '../lib/everyBlock';

export function useEveryBlock(
  api: Pick<IpcApi, 'onBlock' | 'everyBlock'>,
  session: SessionId,
  read: (block: Block) => void
): void {
  useEffect(() => {
    const done = readEveryBlock(api, session);
    const off = api.onBlock(({ session: from, payload }) => {
      if (from === session) read(payload);
    });
    return () => {
      off();
      done();
    };
  }, [api, session, read]);
}
