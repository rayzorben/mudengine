/**
 * Turns a console's cursor green for the off-round: the stretch after each
 * round in which a blessing is cast (`RoundTiming.castMs`), in a fight or out,
 * since the rounds run on. Heard here and told to the terminal through its
 * handle, never a prop: main restates the rounds with every automation push,
 * and a prop would draw the console's component again each time. A console in
 * no pane keeps the beat and is told nothing.
 */
import { useEffect, useRef, type RefObject } from 'react';

import type { IpcApi, SessionId } from '@shared/ipc';
import type { TerminalHandle } from '../components/TerminalView';
import { anchorOf, intoRound, type RoundAnchor } from '../lib/gameRounds';

export function useOffRoundCursor(
  api: Pick<IpcApi, 'onAutomation'>,
  session: SessionId,
  handle: RefObject<Pick<TerminalHandle, 'offRound'> | null>,
  shown: boolean
): void {
  const beat = useRef<{ anchor: RoundAnchor | null; castMs: number }>({ anchor: null, castMs: 0 });
  /** Sets the cursor for this moment and the timer for the next change; null while in no pane. */
  const turnRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const stop = api.onAutomation(({ session: from, payload }) => {
      if (from !== session) return;
      const held = beat.current;
      const anchor = anchorOf(held.anchor, payload.rounds, Date.now());
      const castMs = payload.rounds?.castMs ?? 0;
      if (anchor === held.anchor && castMs === held.castMs) return;
      beat.current = { anchor, castMs };
      turnRef.current?.();
    });
    return () => {
      stop();
      beat.current = { anchor: null, castMs: 0 };
    };
  }, [api, session]);

  useEffect(() => {
    if (!shown) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const turn = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      const { anchor, castMs } = beat.current;
      if (anchor === null) {
        handle.current?.offRound(false);
        return;
      }
      const into = intoRound(anchor, Date.now());
      const off = into < castMs;
      handle.current?.offRound(off);
      timer = setTimeout(turn, (off ? castMs : anchor.periodMs) - into);
    };
    turnRef.current = turn;
    turn();
    return () => {
      turnRef.current = null;
      if (timer !== null) clearTimeout(timer);
      handle.current?.offRound(false);
    };
  }, [handle, shown]);
}
