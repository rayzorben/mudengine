/**
 * The room of a portal that landed with no room printed, asked for with one
 * bare Enter on the prompt that showed it (`CharacterTracker.landedUnseen`,
 * MajorMUD's `sys go`). It is asked whoever sent the portal: a walk's step, a
 * step whose walk a fight stopped as it went out, or the teleport out at low
 * health (`FleeGoto`). Only a walk still stepping used to ask, and Yang stood
 * at Rhudaur's Massive Doors and in the Halls of the Dead with the client
 * reading the room left (OCI, 2026-12-02). Not from a room left unseen (todo
 * 808). See `mudengine-automation` › `parts/walking.md` › *A portal that
 * landed unseen is asked at once*.
 */
import { t } from '../app/i18n';
import type { CommandQueue } from '../automation/CommandQueue';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { REREAD_ROOM } from '../../shared/commands';
import { NUDGE_KEY, seesNoRoom } from '../../shared/walk';

export function askLanding(
  tracker: Pick<CharacterTracker, 'landedUnseen' | 'current'>,
  queue: Pick<CommandQueue, 'enqueue'>
): void {
  // From a room left unseen the reprint names nothing and would spend the promise (808).
  if (!tracker.landedUnseen || seesNoRoom(tracker.current)) return;
  queue.enqueue({
    command: REREAD_ROOM,
    priority: 'probe',
    coalesceKey: NUDGE_KEY,
    reason: t('automation.walk.reasonLanded'),
    decision: 'walk-nudge'
  });
}
