import { useEffect, useState } from 'react';

import { runIsFor, type QuestRunProgress, type StepRef } from '@shared/quests';
import { errorMessage } from '@shared/values';

/**
 * The Run it press for one step, as the plan's head and a quest tile both draw
 * it. Main refuses out loud with a sentence (the switch is off, a route is
 * walking), and it is drawn beside the button because the person is looking
 * at the button. Cleared by the next press and by the run starting.
 *
 * A character leading a party is asked first which members come along
 * (`RunAlong`): the press opens the choice, and the choice starts the run.
 */
export function useRunPress(
  onRun: ((step: StepRef, party: readonly string[]) => Promise<string | null>) | null,
  target: StepRef | null,
  run: QuestRunProgress | null,
  party: readonly string[]
): {
  refused: string | null;
  starting: boolean;
  /** This step's run is the one main carries, under way or ended. */
  mine: boolean;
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
  const mine = run !== null && runIsFor(run, target) && run.status !== 'idle';
  const running = mine && run?.status === 'running';
  useEffect(() => {
    if (running) setRefused(null);
  }, [running]);
  const go = (along: readonly string[]): void => {
    setChoosing(false);
    if (onRun === null || target === null || starting) return;
    setStarting(true);
    setRefused(null);
    void onRun(target, along)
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
    mine,
    running,
    choosing: choosing && party.length > 0,
    press,
    go,
    cancel
  };
}
