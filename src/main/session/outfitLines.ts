/**
 * What `StopperOutfit` sends for itself: the hand-over, and the room printed
 * again to see who has come in. Why it looks: `StopperOutfit.seek`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CommandQueue } from '../automation/CommandQueue';
import { REREAD_ROOM } from '../../shared/commands';
import { playerKey } from '../../shared/players';
import type { StopperOutfitParts } from './StopperOutfit';

export function outfitLines(
  queue: Pick<CommandQueue, 'enqueue'>
): Pick<StopperOutfitParts, 'give' | 'look'> {
  return {
    give: (item, who, stillWanted) =>
      queue.enqueue({
        command: `give ${item} to ${who}`,
        priority: 'probe',
        coalesceKey: `give:${playerKey(who)}`,
        decision: 'party-stoppers',
        expiresAt: Date.now() + tuning().remotes.replyMs,
        stillWanted,
        reason: t('automation.stoppers.reasonGive', { who, item })
      }),
    look: (who, stillWanted, onSent) =>
      void queue.enqueue({
        command: REREAD_ROOM,
        priority: 'probe',
        coalesceKey: 'party:stoppers:look',
        decision: 'party-stoppers',
        stillWanted,
        onSent,
        reason: t('automation.stoppers.reasonLook', { who })
      })
  };
}
