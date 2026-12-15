/**
 * Which characters this window reads every block of. Main sends a window only
 * the blocks every window reads (talk, and what may raise a notice) unless it
 * says it reads the rest of a character's (`Send.everyBlock`). Two views can
 * read the same character's, so the readers are counted and main is told when
 * the first comes and the last goes.
 */
import type { IpcApi, SessionId } from '@shared/ipc';

const readers = new Map<SessionId, number>();

/** One more reader of every block of `session`; the answer is called when it stops reading. */
export function readEveryBlock(api: Pick<IpcApi, 'everyBlock'>, session: SessionId): () => void {
  const before = readers.get(session) ?? 0;
  readers.set(session, before + 1);
  if (before === 0) api.everyBlock(session, true);
  let reading = true;
  return () => {
    // Idempotent: an effect's cleanup may run more than once.
    if (!reading) return;
    reading = false;
    const left = (readers.get(session) ?? 1) - 1;
    if (left > 0) return void readers.set(session, left);
    readers.delete(session);
    api.everyBlock(session, false);
  };
}
