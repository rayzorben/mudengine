import { memo, useMemo } from 'react';
import { t } from '../lib/i18n';
import type { Inventory } from '@shared/character';
import { loadCost } from '@shared/loadCost';
import type { RoundTiming } from '@shared/roundTiming';

/** Seconds to two places: a step and a round are told apart in tenths. */
const seconds = (ms: number): string => (ms / 1000).toFixed(2);

interface LoadLinesProps {
  /** Steps each leg of the running loop took (`LoopProgress.legSteps`). */
  legSteps: readonly number[];
  inventory: Pick<Inventory, 'encumbrance' | 'encumbranceMax' | 'coins'>;
  /** The measured round and step; null before a round is seen. */
  rounds: RoundTiming | null;
}

/**
 * What a step costs the running loop and what a lighter pack would save
 * (`shared/loadCost.ts`). Says nothing while the step or the round is
 * unmeasured, and nothing about weight where the step does not follow it.
 */
function LoadLines({ legSteps, inventory, rounds }: LoadLinesProps) {
  const { encumbrance, encumbranceMax, coins } = inventory;
  const periodMs = rounds?.periodMs ?? null;
  const stepMs = rounds?.stepMs ?? null;
  const cost = useMemo(
    () => loadCost({ stepMs, roundMs: periodMs, encumbrance, encumbranceMax, legSteps, coins }),
    [stepMs, periodMs, encumbrance, encumbranceMax, legSteps, coins]
  );
  if (cost === null) return null;
  const { lighter } = cost;
  return (
    <div className="walk-reason from-medium">
      <div>
        {cost.loadMs === null || cost.loadMs <= 0
          ? t('cards.navigation.loop.load.step', {
              step: seconds(cost.stepMs),
              round: seconds(cost.roundMs)
            })
          : t('cards.navigation.loop.load.stepLoaded', {
              step: seconds(cost.stepMs),
              load: seconds(cost.loadMs),
              round: seconds(cost.roundMs)
            })}
      </div>
      {lighter !== null && (
        <div>
          {lighter.legs === 1
            ? t('cards.navigation.loop.load.lighter.one', {
                total: cost.legs,
                weight: lighter.weight
              })
            : t('cards.navigation.loop.load.lighter.many', {
                legs: lighter.legs,
                total: cost.legs,
                weight: lighter.weight
              })}
        </div>
      )}
      {lighter !== null && lighter.coins !== null && (
        <div>
          {lighter.coins.enough
            ? t('cards.navigation.loop.load.coinsEnough', { weight: lighter.coins.weight })
            : t('cards.navigation.loop.load.coinsShort', { weight: lighter.coins.weight })}
        </div>
      )}
    </div>
  );
}

export default memo(LoadLines);
