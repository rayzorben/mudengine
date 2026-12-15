/**
 * What a window says of itself that decides which pushes it is sent: the line
 * feed, the debug view, the characters it reads every block of, and the
 * characters it has on screen. Each is kept with the window in the registry,
 * so a destroyed window takes its interest with it. A window putting a
 * character on screen is sent what it missed while the character was off it,
 * as it stands. See mudengine-session › `parts/hosts.md` › *Who is sent a push*.
 */
import { Send, SHOWN_PUSHES, type OnScreen, type SessionId } from '../../shared/ipc';
import type { Transport } from '../host/Host';
import type { WindowRegistry } from '../windows/WindowRegistry';

export interface FeedHandlerDeps {
  transport: Pick<Transport, 'on'>;
  windows: Pick<
    WindowRegistry,
    'setDiagnostics' | 'setDebugging' | 'setEveryBlock' | 'setShowing' | 'toWindow'
  >;
  /** A character of this client's as its cards draw it now; null for one it does not run. */
  onScreen(session: SessionId): OnScreen | null;
}

const SHOWN_FIELDS = Object.keys(SHOWN_PUSHES) as (keyof typeof SHOWN_PUSHES)[];

export function handleFeeds({ transport, windows, onScreen }: FeedHandlerDeps): void {
  transport.on(Send.diagnostics, (caller, showing: unknown) => {
    windows.setDiagnostics(caller.windowId, showing === true);
  });

  // The debug view's own feed. See `Send.debugFeed` for why it is not the diagnostics flag.
  transport.on(Send.debugFeed, (caller, showing: unknown) => {
    windows.setDebugging(caller.windowId, showing === true);
  });

  transport.on(Send.everyBlock, (caller, session: unknown, reading: unknown) => {
    if (typeof session === 'string') {
      windows.setEveryBlock(caller.windowId, session, reading === true);
    }
  });

  transport.on(Send.showing, (caller, session: unknown, on: unknown) => {
    if (typeof session !== 'string') return;
    // Set first, so nothing pushed after the read below is missed.
    const owed = windows.setShowing(caller.windowId, session, on === true);
    const now = owed.length === 0 ? null : onScreen(session);
    if (now === null) return;
    for (const field of SHOWN_FIELDS) {
      const channel = SHOWN_PUSHES[field];
      if (owed.includes(channel)) {
        windows.toWindow(caller.windowId, channel, { session, payload: now[field] });
      }
    }
  });
}
