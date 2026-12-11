/**
 * The room of a portal that landed with no room printed, asked for with one
 * bare Enter on the prompt that showed it (`CharacterTracker.landedUnseen`,
 * MajorMUD's `sys go`). It is asked whoever sent the portal: a walk's step, a
 * step whose walk a fight stopped as it went out, or the teleport out at low
 * health (`FleeGoto`). Only a walk still stepping used to ask, and Yang stood
 * at Rhudaur's Massive Doors and in the Halls of the Dead with the client
 * reading the room left (OCI, 2026-12-02). A room script's is not asked from a
 * room left unseen (todo 808); a `sys go` is. See `mudengine-automation` ›
 * `parts/walking.md` › *A portal that landed unseen is asked at once*.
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
  const landed = tracker.landedUnseen;
  if (landed === null) return;
  /*
   * From a room left unseen a script's reprint names nothing and would spend
   * the promise (808). A `sys go` that `moved` has left the room, so its Enter
   * prints the landing: unasked, Rayzor left the Dark Cave for Khazarad with
   * the client still reading the cave, and walked away from the party member
   * who had teleported with him (OCI, 2026-12-11).
   */
  if (landed === 'answered' && seesNoRoom(tracker.current)) return;
  queue.enqueue({
    command: REREAD_ROOM,
    priority: 'probe',
    coalesceKey: NUDGE_KEY,
    reason: t('automation.walk.reasonLanded'),
    decision: 'walk-nudge'
  });
}
