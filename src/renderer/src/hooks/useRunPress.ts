import { useEffect, useState } from 'react';

import type { QuestRunProgress } from '@shared/quests';
import { errorMessage } from '@shared/values';

/**
 * The Run it press for one step or one weekly quest, as the plan's head and the
 * tiles draw it. `mine` is whether the run main carries is this one's. Main refuses out loud with a sentence (the switch is off, a route is
 * walking), and it is drawn beside the button because the person is looking
 * at the button. Cleared by the next press and by the run starting.
 *
 * A character leading a party is asked first which members come along
 * (`RunAlong`): the press opens the choice, and the choice starts the run.
 */
export function useRunPress(
  onRun: ((party: readonly string[]) => Promise<string | null>) | null,
  run: QuestRunProgress | null,
  mine: boolean,
  party: readonly string[]
): {
  refused: string | null;
  starting: boolean;
  running: boolean;
  /** The members are being chosen. */
  choosing: boolean;
  press(): void;
  /** Starts the run with the members chosen. */
  go(along: readonly string[]): void;
  cancel(): void;
} {
  const [refused, setRefused] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const running = mine && run?.status === 'running';
  useEffect(() => {
    if (running) setRefused(null);
  }, [running]);
  const go = (along: readonly string[]): void => {
    setChoosing(false);
    if (onRun === null || starting) return;
    setStarting(true);
    setRefused(null);
    void onRun(along)
      .then((answer) => setRefused(answer))
      .catch((error: unknown) => setRefused(errorMessage(error)))
      .finally(() => setStarting(false));
  };
  const press = (): void => {
    if (party.length === 0) go([]);
    else setChoosing((now) => !now);
  };
  const cancel = (): void => setChoosing(false);
  return {
    refused,
    starting,
    running,
    choosing: choosing && party.length > 0,
    press,
    go,
    cancel
  };
}
