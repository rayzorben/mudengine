import { useCallback, useEffect, useRef, useState } from 'react';

import type { UpdateState } from '@shared/update';

export interface Update {
  /** Null before main has answered, and for good on a host that does not update itself. */
  state: UpdateState | null;
  /** Ask the channel now. Resolves to what main answered. */
  check(): Promise<UpdateState | null>;
  /** Run the offered build at the next start, or the build that is running now. */
  choose(use: boolean): Promise<UpdateState | null>;
}

/**
 * What main knows about a newer build, mirrored as `useConfig` mirrors the
 * options file: `getUpdate` covers the time before the first push, and a push
 * that landed while it was in flight is kept, since the state carries no
 * clock to compare and a push is never the older of the two.
 */
export function useUpdate(): Update {
  const [state, setState] = useState<UpdateState | null>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    let pushed = false;
    const off = window.mudengine.onUpdate((next) => {
      pushed = true;
      setState(next);
    });
    void window.mudengine.getUpdate().then((current) => {
      if (live.current && !pushed) setState(current);
    });
    return () => {
      live.current = false;
      off();
    };
  }, []);

  const check = useCallback(async () => {
    const answer = await window.mudengine.checkForUpdate();
    if (live.current) setState(answer);
    return answer;
  }, []);

  const choose = useCallback(async (use: boolean) => {
    const answer = await window.mudengine.chooseUpdate(use);
    if (live.current) setState(answer);
    return answer;
  }, []);

  return { state, check, choose };
}
