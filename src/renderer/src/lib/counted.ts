/**
 * Something a window tells main of one character while any of its views wants
 * it. Two views can want the same character's, so the askers are counted and
 * main is told when the first comes and the last goes.
 */
import type { SessionId } from '@shared/ipc';

/** Tells main a character is wanted or no longer is. */
export type Tell = (session: SessionId, on: boolean) => void;

/** One count per thing told: `ask` adds an asker and answers how it stops asking. */
export function counted(): (tell: Tell, session: SessionId) => () => void {
  const askers = new Map<SessionId, number>();
  return (tell, session) => {
    const before = askers.get(session) ?? 0;
    askers.set(session, before + 1);
    if (before === 0) tell(session, true);
    let asking = true;
    return () => {
      // Idempotent: an effect's cleanup may run more than once.
      if (!asking) return;
      asking = false;
      const left = (askers.get(session) ?? 1) - 1;
      if (left > 0) return void askers.set(session, left);
      askers.delete(session);
      tell(session, false);
    };
  };
}
