/**
 * One bare Enter for a room the realm did not print: a portal that landed
 * (`CharacterTracker.landedUnseen`, MajorMUD's `sys go`), a failed command,
 * or a move written off (`Claims`), whoever sent it. Only a walk still
 * stepping used to ask after a portal, and Yang stood at Rhudaur's Massive
 * Doors with the client reading the room left (OCI, 2026-12-02). A room
 * script's is not asked from a room left unseen (todo 808); a `sys go` is. See
 * `mudengine-automation` › `parts/walking.md` › *A portal that landed unseen
 * is asked at once* and the bullet after it.
 */
import { tuning } from '../app/tuning';
import { t } from '../app/i18n';
import type { CommandQueue, Intent } from '../automation/CommandQueue';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { Block, BlockType } from '../../shared/blocks';
import { REREAD_ROOM } from '../../shared/commands';
import { NUDGE_KEY, seesNoRoom } from '../../shared/walk';

type AskQueue = Pick<CommandQueue, 'offer'>;
type MovesOwed = Pick<CharacterTracker, 'pendingMoves'>;

/** What the realm answers a command it did not run; a refused direction has its own (`RefusalLook`). */
const FAILED: ReadonlySet<BlockType> = new Set<BlockType>([
  'command-no-effect',
  'target-missing',
  'room-command-refused',
  'command-not-understood'
]);

/** After each line, once the tracker has read it. */
export function askUnprintedRoom(
  block: Pick<Block, 'type'>,
  tracker: MovesOwed & Pick<CharacterTracker, 'landedUnseen' | 'current'>,
  queue: AskQueue
): void {
  askLanding(tracker, queue);
  askAfterFailure(block, tracker, queue);
}

/**
 * A command failed, so the room may not be the one the client holds: one Enter
 * reads it again, whoever sent the command (Ray, 2027-01-01). While a move is
 * still owed its room is on the way, and the write-off asks if none comes.
 */
export function askAfterFailure(
  block: Pick<Block, 'type'>,
  tracker: MovesOwed,
  queue: AskQueue
): void {
  if (FAILED.has(block.type)) askWhenNoneOwed(tracker, queue, t('automation.walk.reasonFailed'));
}

/**
 * An Enter that goes only while no move is owed, asked again at the send: sent
 * behind a portal out of a dark room, its dark reprint would be read as the
 * landing (todo 808). On a key of its own, since the walk cancels the nudge's.
 */
export function askWhenNoneOwed(tracker: MovesOwed, queue: AskQueue, reason: string): void {
  const noneOwed = (): boolean => tracker.pendingMoves === 0;
  if (!noneOwed()) return;
  askRoom(queue, {
    coalesceKey: 'room:unprinted',
    expiresAt: Date.now() + tuning().parse.staleMoveMs,
    reason,
    stillWanted: noneOwed
  });
}

function askRoom(
  queue: AskQueue,
  terms: Pick<Intent, 'coalesceKey' | 'reason' | 'expiresAt' | 'stillWanted'>
): void {
  queue.offer({ command: REREAD_ROOM, priority: 'probe', decision: 'walk-nudge', ...terms });
}

export function askLanding(
  tracker: Pick<CharacterTracker, 'landedUnseen' | 'current'>,
  queue: AskQueue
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
  askRoom(queue, { coalesceKey: NUDGE_KEY, reason: t('automation.walk.reasonLanded') });
}
