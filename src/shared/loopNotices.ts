/**
 * A loop that stopped on failed legs and will not be tried again, as an alert
 * (todo 20261105-1440-02): Rayzor stood for three hours behind a line in the
 * console. Raised on the crossing into `LoopProgress.gaveUp`, so a loop
 * standing given up says it once. It has its own event, so a row can sound it
 * or raise it on the desktop; with no row it shows as a warning.
 */
import type { UiLookup } from './i18n';
import type { LoopProgress } from './loops';
import type { Notice } from './notifications';

export function loopNotices(
  before: LoopProgress,
  after: LoopProgress,
  at: number,
  t: UiLookup
): Notice[] {
  // A stop always states its reason; one that states none has nothing to say.
  if (!after.gaveUp || before.gaveUp || after.reason === null) return [];
  return [
    {
      id: `loop${at}`,
      at,
      severity: 'warning',
      channel: 'movement',
      event: 'loop-gave-up',
      text: t('cards.alerts.loop.gaveUp', {
        loopName: after.name ?? t('phone.loops.unnamed'),
        reason: after.reason
      })
    }
  ];
}
