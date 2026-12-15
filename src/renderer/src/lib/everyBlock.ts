/**
 * Which characters this window reads every block of. Main sends a window only
 * the blocks every window reads (talk, and what may raise a notice) unless it
 * says it reads the rest of a character's (`Send.everyBlock`). Two views can
 * read the same character's, so the readers are counted (`counted`).
 */
import type { IpcApi, SessionId } from '@shared/ipc';
import { counted } from './counted';

const read = counted();

/** One more reader of every block of `session`; the answer is called when it stops reading. */
export function readEveryBlock(api: Pick<IpcApi, 'everyBlock'>, session: SessionId): () => void {
  return read((of, on) => api.everyBlock(of, on), session);
}
