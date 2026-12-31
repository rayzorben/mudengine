/**
 * The trail behind the character for the Map card, while its setting is on:
 * the rooms main kept (`Invoke.walkedRooms`), asked for from the newest one
 * held each time the character moves, and lit by the lap of the loop it is
 * walking or by the clock (`walkedLight`). Null while the setting is off,
 * when nothing is asked and no clock runs.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import type { CardSettings } from '../lib/cards';
import type { WalkedTrail } from '../lib/mapPicture';
import { useAgoNow } from './useNow';
import type { LoopProgress } from '@shared/loops';
import {
  DEFAULT_WALKED_MINUTES,
  WALKED_MINUTES,
  walkedLight,
  withWalked,
  type WalkedRoomsAnswer,
  type WalkedStep
} from '@shared/walked';
import { errorMessage } from '@shared/values';
import type { RoomId } from '@shared/world';

export type LoadWalked = (from: number) => Promise<WalkedRoomsAnswer>;

interface Held {
  steps: readonly WalkedStep[];
  lap: number | null;
  /** This window's clock less main's. */
  ahead: number;
}

const NOTHING: Held = { steps: [], lap: null, ahead: 0 };

export function useWalked(
  load: LoadWalked,
  here: RoomId | null,
  loop: Pick<LoopProgress, 'status' | 'reached' | 'startedAt'>,
  settings: Pick<CardSettings, 'mapWalked' | 'mapWalkedMinutes' | 'mapWalkedColor'> | undefined
): WalkedTrail | null {
  const on = settings?.mapWalked === true;
  const color = settings?.mapWalkedColor;
  const windowMs = (settings?.mapWalkedMinutes ?? DEFAULT_WALKED_MINUTES) * 60_000;
  const [held, setHeld] = useState<Held>(NOTHING);
  const newest = useRef(0);
  newest.current = held.steps.at(-1)?.n ?? 0;
  /* The last ask made, and the ask whose answer is drawn. */
  const asked = useRef(0);
  const drawn = useRef(0);
  const { status, reached, startedAt } = loop;
  const looping = status === 'running' && reached;

  useEffect(() => {
    if (!on) return;
    asked.current += 1;
    const ask = asked.current;
    void load(newest.current)
      .then(({ steps, now, lap }) => {
        // Only an answer older than the one drawn is dropped: on a slow link the next
        // step is asked for before this one is answered.
        if (ask < drawn.current) return;
        drawn.current = ask;
        setHeld((last) => ({
          steps: withWalked(last.steps, steps, now - WALKED_MINUTES.max * 60_000),
          lap,
          ahead: Date.now() - now
        }));
      })
      .catch((error) => {
        // The map draws without its trail, and the next step asks again.
        console.error(`[map] the trail: ${errorMessage(error)}`);
      });
  }, [on, load, here, looping, startedAt]);

  const lap = looping ? held.lap : null;
  const byClock = on && lap === null;
  const time = useAgoNow(byClock);
  const light = useMemo(
    () =>
      !on
        ? null
        : walkedLight(
            held.steps,
            lap !== null ? { lap } : { now: Math.max(time, Date.now()) - held.ahead, windowMs }
          ),
    [on, held, lap, time, windowMs]
  );
  return useMemo(() => (light === null ? null : { light, color }), [light, color]);
}
