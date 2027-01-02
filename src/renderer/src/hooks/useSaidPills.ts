/**
 * One console's messages said once, kept as pills (`lib/saidPills.ts`): what
 * is up, how one is said, and how they are put away. They age only while the
 * console is in a pane and the page is visible.
 */
import { useEffect, useState } from 'react';

import { shortOf } from '../lib/i18n';
import { NO_DRAWN, SaidPills, type DrawnPill } from '../lib/saidPills';

export interface SaidPillsInUse {
  readonly pills: readonly DrawnPill[];
  /** Both keep their identity for the console's life. */
  readonly say: (message: string) => void;
  readonly putAway: () => void;
}

export function useSaidPills(shown: boolean): SaidPillsInUse {
  const [pills, setPills] = useState(NO_DRAWN);
  const [held] = useState(() => {
    const said = new SaidPills(setPills, shortOf);
    return {
      said,
      say: (message: string) => said.say(message),
      putAway: () => said.putAway()
    };
  });

  useEffect(() => {
    const look = (): void => held.said.onScreen(shown && document.visibilityState === 'visible');
    look();
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      held.said.dispose();
    };
  }, [held, shown]);

  return { pills, say: held.say, putAway: held.putAway };
}
