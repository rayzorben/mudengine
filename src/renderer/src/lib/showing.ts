/**
 * Which characters this window has on screen: in a pane, or with a card
 * pinned or in a window of its own. Main sends a window a character's fight
 * results, finds and decision trace only while it says so (`Send.showing`),
 * since only that character's cards draw them. A pane and a pinned card can
 * show the same character, so the views are counted (`counted`).
 */
import type { IpcApi, SessionId } from '@shared/ipc';
import { counted } from './counted';

const show = counted();

/** The characters one view has on screen, as its list moves. */
export interface Shown {
  /** The list now: only a character that came or went is said to main. */
  show(sessions: readonly SessionId[]): void;
}

export function shownBy(api: Pick<IpcApi, 'showing'>): Shown {
  const held = new Map<SessionId, () => void>();
  return {
    show: (sessions) => {
      const now = new Set(sessions);
      for (const session of now) {
        if (!held.has(session)) {
          held.set(
            session,
            show((of, on) => api.showing(of, on), session)
          );
        }
      }
      for (const [session, stop] of held) {
        if (now.has(session)) continue;
        held.delete(session);
        stop();
      }
    }
  };
}
